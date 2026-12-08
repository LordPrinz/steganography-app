import { describe, expect, test } from "bun:test";
import {
  AUTO_SELECTIONS,
  type DecodeResult,
  decodeReceipt,
  type EncodeResult,
} from "@stego/contracts";
import { type ClaimedJob, JobError, type OperationType, type OperationView } from "@stego/db";
import { createMemoryImageRepository } from "@stego/db/testing";
import { deriveImageKey } from "@stego/engine";
import { decodePng, encodePng } from "@stego/image-io";
import { createMemoryObjectStore, newImageKey, type ObjectStore } from "@stego/storage";
import type { JobContext, JobHandler } from "../handlers.ts";
import { createDecodeHandler } from "./decode.ts";
import { createEncodeHandler } from "./encode.ts";

const USER = crypto.randomUUID();
const SECRET = "attack at dawn: ünïcödé ✓";

function noise(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  let state = 0x2545f491;
  for (let i = 0; i < data.length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    data[i] = i % 4 === 3 ? 255 : state & 0xff;
  }
  return { width, height, data };
}

function fixture() {
  const images = createMemoryImageRepository();
  const base = createMemoryObjectStore();
  const puts: string[] = [];
  const deletes: string[] = [];
  const storage: ObjectStore = {
    ...base,
    put: (key, bytes) => {
      puts.push(key);
      return base.put(key, bytes);
    },
    delete: (key) => {
      deletes.push(key);
      return base.delete(key);
    },
  };
  const attached: [string, string][] = [];
  const linked = new Map<string, string>();
  const operations = {
    attachResultImage: async (op: string, image: string) => {
      attached.push([op, image]);
      linked.set(op, image);
    },
    findOwned: async (_user: string, op: string) =>
      ({ result_image_id: linked.get(op) ?? null }) as OperationView,
  };

  async function addImage(pixels = noise(128, 128), userId = USER) {
    const png = await encodePng(pixels);
    const key = newImageKey(userId);
    await storage.put(key, png);
    const row = await images.create(
      {
        userId,
        kind: "original",
        storageKey: key,
        format: "png",
        width: pixels.width,
        height: pixels.height,
        sizeBytes: png.byteLength,
        sha256: "0".repeat(64),
      },
      { maxImages: 100, maxBytes: 1e9 },
    );
    return row as NonNullable<typeof row>;
  }

  function job(
    type: OperationType,
    sourceImageId: string | null,
    params: Record<string, unknown>,
  ): ClaimedJob {
    const id = crypto.randomUUID();
    return {
      id: crypto.randomUUID(),
      operation_id: id,
      status: "running",
      attempts: 1,
      error: null,
      failure_layer: null,
      run_after: new Date(),
      locked_at: new Date(),
      finished_at: null,
      created_at: new Date(),
      operation: {
        id,
        user_id: USER,
        type,
        method: null,
        source_image_id: sourceImageId,
        params,
      },
    };
  }

  const revealed: Record<string, string>[] = [];
  function context(
    message: string | string[] | null = SECRET,
    key: Uint8Array | null = null,
  ): JobContext {
    return {
      signal: new AbortController().signal,
      key: async () => {
        if (key === null) throw new JobError("key_expired");
        return key;
      },
      messages: async () => {
        if (message === null) throw new JobError("message_expired");
        return Array.isArray(message) ? message : [message];
      },
      reveal: async (found) => void revealed.push({ ...found }),
    };
  }

  return { images, storage, puts, deletes, attached, operations, addImage, job, context, revealed };
}

const lsb = { id: "lsb", params: { bitsPerChannel: 1 } };

/** The failure's public code and the layer it names. */
async function failure(promise: Promise<unknown>): Promise<[string, number | undefined]> {
  return promise.then(
    () => ["", undefined],
    (error) => [error instanceof JobError ? error.code : String(error), error.layer],
  );
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  return promise.then(
    () => undefined,
    (error) => (error instanceof JobError ? error.code : String(error)),
  );
}

describe("encode handler", () => {
  test("stores a stego PNG as a new image of the owner and records the metrics", async () => {
    const f = fixture();
    const source = await f.addImage();
    const handler: JobHandler = createEncodeHandler(f);
    const job = f.job("encode", source.id, { layers: [lsb] });
    const result = (await handler(job, f.context())) as EncodeResult;

    expect(result).toMatchObject({
      kind: "encode",
      layers: [{ method: "lsb", messageBytes: new TextEncoder().encode(SECRET).length }],
    });
    expect(result.psnr).toBeGreaterThan(30);
    expect(result.ssim).toBeGreaterThan(0.9);
    const [layer] = result.layers;
    expect(layer?.capacityBytes).toBeGreaterThan(layer?.messageBytes ?? Number.POSITIVE_INFINITY);
    expect(JSON.stringify(result)).not.toContain("attack");

    const [[operationId, imageId]] = f.attached as [[string, string]];
    expect(operationId).toBe(job.operation_id);
    const row = await f.images.findOwned(USER, imageId);
    expect(row).toMatchObject({ kind: "stego", format: "png", width: 128, height: 128 });
    const stored = await f.storage.get((row as NonNullable<typeof row>).storage_key);
    expect(stored?.byteLength).toBe(row?.size_bytes);
    expect((await decodePng(stored as Uint8Array)).width).toBe(128);
  });

  test("reports a null PSNR for an identical image", async () => {
    const f = fixture();
    // Embedding the same message into the stego image again changes nothing.
    const source = await f.addImage();
    const handler = createEncodeHandler(f);
    const first = (await handler(
      f.job("encode", source.id, { layers: [lsb] }),
      f.context(),
    )) as EncodeResult;
    const [, stegoId] = f.attached[0] as [string, string];
    const again = (await handler(
      f.job("encode", stegoId, { layers: [lsb] }),
      f.context(),
    )) as EncodeResult;
    expect(first.psnr).not.toBeNull();
    expect(again.psnr).toBeNull();
    expect(JSON.parse(JSON.stringify(again)).psnr).toBeNull();
  });

  test("fails for good, with a public code, when it cannot encode", async () => {
    const f = fixture();
    const handler = createEncodeHandler(f);
    const small = await f.addImage(noise(16, 16));
    const big = await f.addImage();

    expect(
      await code(handler(f.job("encode", small.id, { layers: [lsb] }), f.context("x".repeat(500)))),
    ).toBe("capacity_exceeded");
    expect(await code(handler(f.job("encode", big.id, { layers: [lsb] }), f.context(null)))).toBe(
      "message_expired",
    );
    expect(
      await code(handler(f.job("encode", crypto.randomUUID(), { layers: [lsb] }), f.context())),
    ).toBe("source_missing");
    expect(await code(handler(f.job("encode", null, { layers: [lsb] }), f.context()))).toBe(
      "source_missing",
    );
    expect(await code(handler(f.job("encode", big.id, { layers: [] }), f.context()))).toBe(
      "invalid_params",
    );
    expect(await code(handler(f.job("encode", big.id, {}), f.context()))).toBe("invalid_params");
    expect(f.attached).toEqual([]);
  });

  test("hides several layers in one image and reports each", async () => {
    const f = fixture();
    const source = await f.addImage();
    const layers = [lsb, { id: "dwt-qim" }, { id: "dct-koch-zhao" }];
    const job = f.job("encode", source.id, { layers });
    const result = (await createEncodeHandler(f)(
      job,
      f.context(["one", "two", "three"]),
    )) as EncodeResult;
    expect(result.layers.map((l) => [l.method, l.messageBytes])).toEqual([
      ["lsb", 3],
      ["dwt-qim", 3],
      ["dct-koch-zhao", 5],
    ]);
    expect(JSON.stringify(result)).not.toContain("three");
    const [[, stegoId]] = f.attached as [[string, string]];
    const found = (await createDecodeHandler(f)(
      f.job("decode", stegoId, { method: "auto" }),
      f.context(),
    )) as DecodeResult;
    expect(found.found).toEqual(["lsb", "dct-koch-zhao", "dwt-qim"]);
    expect(f.revealed).toEqual([{ lsb: "one", "dwt-qim": "two", "dct-koch-zhao": "three" }]);
  });

  test("a list decode reveals layers with other parameters or a code that auto cannot read", async () => {
    const f = fixture();
    const source = await f.addImage();
    const layers = [
      lsb,
      { id: "dwt-qim", params: { band: "LL", level: 2, step: 64 } },
      { id: "dct-koch-zhao", ecc: { code: "hamming74" } },
    ];
    await createEncodeHandler(f)(
      f.job("encode", source.id, { layers }),
      f.context(["one", "two", "three"]),
    );
    const [, stegoId] = f.attached.at(-1) as [string, string];
    const decode = createDecodeHandler(f);

    const listed = (await decode(
      f.job("decode", stegoId, { method: layers }),
      f.context(),
    )) as DecodeResult;
    expect(listed.found).toEqual(["lsb", "dwt-qim", "dct-koch-zhao"]);
    expect(f.revealed.at(-1)).toEqual({ lsb: "one", "dwt-qim": "two", "dct-koch-zhao": "three" });

    // Auto tries the defaults only, so it reads the LSB layer and misses the other two.
    const auto = (await decode(
      f.job("decode", stegoId, { method: "auto" }),
      f.context(),
    )) as DecodeResult;
    expect(auto.found).toEqual(["lsb"]);
    expect(f.revealed.at(-1)).toEqual({ lsb: "one" });
  });

  test("names the layer that does not fit or does not survive, without the message", async () => {
    const f = fixture();
    const handler = createEncodeHandler(f);
    const small = await f.addImage(noise(16, 16));
    const big = await f.addImage();
    // 16 x 16 holds an LSB frame of 90 bytes, so the second layer is the first that does not fit.
    expect(
      await failure(
        handler(
          f.job("encode", small.id, { layers: [lsb, { id: "dwt-qim" }] }),
          f.context(["ok", "x".repeat(500)]),
        ),
      ),
    ).toEqual(["capacity_exceeded", 1]);
    expect(
      await failure(
        handler(f.job("encode", big.id, { layers: [lsb] }), f.context(["x".repeat(99999)])),
      ),
    ).toEqual(["capacity_exceeded", 0]);
    // A message count that does not match the layers is a bad job, not a crash.
    expect(
      await code(
        handler(f.job("encode", big.id, { layers: [lsb, { id: "dwt-qim" }] }), f.context("only")),
      ),
    ).toBe("invalid_params");
    expect(f.attached).toEqual([]);
  });

  test("does not read another user's image", async () => {
    const f = fixture();
    const theirs = await f.addImage(noise(128, 128), crypto.randomUUID());
    const handler = createEncodeHandler(f);
    expect(await code(handler(f.job("encode", theirs.id, { layers: [lsb] }), f.context()))).toBe(
      "source_missing",
    );
  });

  test("removes the object and fails for good when the quota is full", async () => {
    const f = fixture();
    const source = await f.addImage();
    const handler = createEncodeHandler({
      ...f,
      images: { ...f.images, create: async () => null },
    });
    f.puts.length = 0;
    expect(await code(handler(f.job("encode", source.id, { layers: [lsb] }), f.context()))).toBe(
      "quota_exceeded",
    );
    expect(f.puts).toHaveLength(1);
    expect(f.deletes).toEqual(f.puts);
    expect(f.attached).toEqual([]);
  });

  test("removes the row and the object when linking the operation fails", async () => {
    const f = fixture();
    const source = await f.addImage();
    const handler = createEncodeHandler({
      ...f,
      operations: {
        ...f.operations,
        attachResultImage: async () => {
          throw new Error("database down");
        },
      },
    });
    f.puts.length = 0;
    await expect(
      handler(f.job("encode", source.id, { layers: [lsb] }), f.context()),
    ).rejects.toThrow("database down");
    expect(f.puts).toHaveLength(1);
    expect(f.deletes).toEqual(f.puts);
    expect((await f.images.usage(USER)).count).toBe(1);
  });

  test("a re-run of a finished encode stores no second image", async () => {
    const f = fixture();
    const source = await f.addImage();
    const handler = createEncodeHandler(f);
    const job = f.job("encode", source.id, { layers: [lsb] });
    const first = (await handler(job, f.context())) as EncodeResult;
    f.puts.length = 0;
    const again = (await handler(job, f.context())) as EncodeResult;
    expect(f.puts).toEqual([]);
    expect(f.attached).toHaveLength(1);
    expect((await f.images.usage(USER)).count).toBe(2);
    expect(again).toMatchObject({ kind: "encode", layers: first.layers });
  });

  test("writes nothing once aborted", async () => {
    const f = fixture();
    const source = await f.addImage();
    f.puts.length = 0;
    const abort = new AbortController();
    abort.abort(new JobError("timeout"));
    const handler = createEncodeHandler(f);
    expect(
      await code(
        handler(f.job("encode", source.id, { layers: [lsb] }), {
          ...f.context(),
          signal: abort.signal,
        }),
      ),
    ).toBe("timeout");
    expect(f.puts).toEqual([]);
  });
});

describe("keyed jobs", () => {
  const KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const OTHER_KEY = Uint8Array.from({ length: 32 }, (_, i) => 100 + i);

  async function keyedStego(f: ReturnType<typeof fixture>, layer: Record<string, unknown>) {
    const source = await f.addImage(noise(256, 256));
    const result = (await createEncodeHandler(f)(
      f.job("encode", source.id, { layers: [layer], keyed: true }),
      f.context(SECRET, KEY),
    )) as EncodeResult;
    expect(result.layers[0]?.messageBytes).toBe(new TextEncoder().encode(SECRET).length);
    return (f.attached.at(-1) as [string, string])[1];
  }

  test("a keyed encode is revealed only with the same key, by a chosen method and by auto", async () => {
    const f = fixture();
    const id = await keyedStego(f, lsb);
    const decode = createDecodeHandler(f);

    await decode(f.job("decode", id, { method: lsb, keyed: true }), f.context(SECRET, KEY));
    expect(f.revealed).toEqual([{ lsb: SECRET }]);
    f.revealed.length = 0;
    await decode(f.job("decode", id, { method: "auto", keyed: true }), f.context(SECRET, KEY));
    expect(f.revealed).toEqual([{ lsb: SECRET }]);
    f.revealed.length = 0;

    for (const [params, key] of [
      [{ method: lsb, keyed: true }, OTHER_KEY],
      [{ method: lsb }, null],
      [{ method: "auto", keyed: true }, OTHER_KEY],
    ] as const) {
      const result = (await decode(
        f.job("decode", id, params),
        f.context(SECRET, key),
      )) as DecodeResult;
      expect(result.detected).toBeNull();
    }
    expect(f.revealed).toEqual([]);
  });

  test.each([
    ["lsb", lsb],
    ["dct-koch-zhao", { id: "dct-koch-zhao", params: {} }],
    ["dwt-qim", { id: "dwt-qim", params: { band: "LL", level: 2, step: 32 } }],
  ])(
    "a decode with another valid key finds nothing and stores no message (%s)",
    async (_n, layer) => {
      const f = fixture();
      const id = await keyedStego(f, layer);
      const decode = createDecodeHandler(f);
      for (const method of [layer, "auto"] as const) {
        const result = await decode(
          f.job("decode", id, { method, keyed: true }),
          f.context(SECRET, OTHER_KEY),
        );
        const stored = JSON.stringify(result);
        expect(stored).not.toContain("attack");
        expect(stored).not.toContain("dawn");
        expect(stored).not.toContain("ünïcödé");
        expect((result as DecodeResult).detected).toBeNull();
        expect((result as DecodeResult).found).toEqual([]);
      }
      expect(f.revealed).toEqual([]);
    },
  );

  test.each([
    ["lsb", lsb, "lsb"],
    ["dct-koch-zhao", { id: "dct-koch-zhao", params: {} }, "dct-koch-zhao"],
    ["dwt-qim", { id: "dwt-qim", params: { band: "LL", level: 2, step: 32 } }, "dwt-qim"],
  ])(
    "encode then decode with the same key hands the message back and keeps it out of the result (%s)",
    async (_n, layer, id) => {
      const f = fixture();
      const imageId = await keyedStego(f, layer);
      const result = await createDecodeHandler(f)(
        f.job("decode", imageId, { method: layer, keyed: true }),
        f.context(null, KEY),
      );
      expect(f.revealed).toEqual([{ [id]: SECRET }]);
      expect(JSON.stringify(result)).not.toContain("attack");
    },
  );

  describe("with an account placement (ADR 12)", () => {
    const salt = Uint8Array.from({ length: 16 }, (_, i) => 7 * i);
    const placement = {
      keyId: crypto.randomUUID(),
      salt: Buffer.from(salt).toString("base64url"),
    };
    const imageKey = deriveImageKey(KEY, salt);

    test("the stego row records the placement and the result carries the receipt", async () => {
      const f = fixture();
      const source = await f.addImage(noise(256, 256));
      const layers = [lsb, { id: "dct-koch-zhao", params: {} }];
      const job = f.job("encode", source.id, { layers, keyed: true, placement });
      const handler = createEncodeHandler(f);
      const result = (await handler(job, f.context(["one", "two"], imageKey))) as EncodeResult;
      expect(decodeReceipt(result.receipt ?? "")).toEqual(placement);

      const stegoId = (f.attached.at(-1) as [string, string])[1];
      const row = await f.images.findOwned(USER, stegoId);
      expect(row?.placement_key_id).toBe(placement.keyId);
      expect(row?.placement_salt).toEqual(salt);
      expect(await f.images.findPlacementBySha(USER, row?.sha256 as string)).toEqual({
        keyId: placement.keyId,
        salt,
      });

      // A retry of the same job (same params, same salt) stores nothing new and answers the same receipt.
      f.puts.length = 0;
      const again = (await handler(job, f.context(["one", "two"], imageKey))) as EncodeResult;
      expect(f.puts).toEqual([]);
      expect(again.receipt).toBe(result.receipt as string);

      // Both layers come back with the image key; the bare user key reads nothing.
      const decode = createDecodeHandler(f);
      await decode(
        f.job("decode", stegoId, { method: layers, keyed: true, placement }),
        f.context(null, imageKey),
      );
      expect(f.revealed).toEqual([{ lsb: "one", "dct-koch-zhao": "two" }]);
      f.revealed.length = 0;
      const wrong = (await decode(
        f.job("decode", stegoId, { method: "auto", keyed: true }),
        f.context(null, KEY),
      )) as DecodeResult;
      expect(wrong.found).toEqual([]);
      expect(JSON.stringify(result)).not.toContain(Buffer.from(imageKey).toString("base64url"));
    });

    test("a placement without keyed, or with a malformed salt, is invalid_params", async () => {
      const f = fixture();
      const source = await f.addImage();
      const handler = createEncodeHandler(f);
      expect(
        await code(handler(f.job("encode", source.id, { layers: [lsb], placement }), f.context())),
      ).toBe("invalid_params");
      expect(
        await code(
          handler(
            f.job("encode", source.id, {
              layers: [lsb],
              keyed: true,
              placement: { ...placement, salt: "short" },
            }),
            f.context(SECRET, imageKey),
          ),
        ),
      ).toBe("invalid_params");
      expect(f.attached).toEqual([]);
    });
  });

  test("a keyed job without its key fails for good with key_expired", async () => {
    const f = fixture();
    const source = await f.addImage();
    expect(
      await code(
        createEncodeHandler(f)(
          f.job("encode", source.id, { layers: [lsb], keyed: true }),
          f.context(SECRET, null),
        ),
      ),
    ).toBe("key_expired");
    expect(
      await code(
        createDecodeHandler(f)(
          f.job("decode", source.id, { method: lsb, keyed: true }),
          f.context(SECRET, null),
        ),
      ),
    ).toBe("key_expired");
  });
});

describe("decode handler", () => {
  async function stegoImage(
    f: ReturnType<typeof fixture>,
    layer: Record<string, unknown>,
    message = SECRET,
  ) {
    const source = await f.addImage();
    await createEncodeHandler(f)(
      f.job("encode", source.id, { layers: [layer] }),
      f.context(message),
    );
    const [, id] = f.attached.at(-1) as [string, string];
    return id;
  }

  test("reveals the message of the chosen method and keeps it out of the result", async () => {
    const f = fixture();
    const id = await stegoImage(f, lsb);
    const result = (await createDecodeHandler(f)(
      f.job("decode", id, { method: lsb }),
      f.context(),
    )) as DecodeResult;
    expect(f.revealed).toEqual([{ lsb: SECRET }]);
    expect(result).toMatchObject({
      kind: "decode",
      detected: "lsb",
      found: ["lsb"],
      attempts: [
        {
          method: "lsb",
          outcome: "found",
          messageBytes: new TextEncoder().encode(SECRET).length,
          bitsRead: (new TextEncoder().encode(SECRET).length + 12) * 8,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("attack");
  });

  test("a wrong method finds nothing", async () => {
    const f = fixture();
    const id = await stegoImage(f, lsb);
    const result = (await createDecodeHandler(f)(
      f.job("decode", id, { method: { id: "dct-koch-zhao", params: {} } }),
      f.context(),
    )) as DecodeResult;
    expect(result.detected).toBeNull();
    expect(result.attempts[0]?.outcome).toBe("no-message");
    expect(f.revealed).toEqual([]);
  });

  test("auto tries every method and finds the one that was used", async () => {
    const f = fixture();
    const id = await stegoImage(f, { id: "dwt-qim", params: { band: "LL", level: 2, step: 32 } });
    const result = (await createDecodeHandler(f)(
      f.job("decode", id, { method: "auto" }),
      f.context(),
    )) as DecodeResult;
    expect(result.attempts.map((a) => a.method)).toEqual(AUTO_SELECTIONS.map((s) => s.id));
    expect(result.detected).toBe("dwt-qim");
    expect(result.attempts.find((a) => a.method === "dwt-qim")?.outcome).toBe("found");
    expect(f.revealed).toEqual([{ "dwt-qim": SECRET }]);
  });

  test("auto on a clean image finds no message with any method", async () => {
    const f = fixture();
    const clean = await f.addImage();
    const result = (await createDecodeHandler(f)(
      f.job("decode", clean.id, { method: "auto" }),
      f.context(),
    )) as DecodeResult;
    expect(result.detected).toBeNull();
    expect(result.attempts).toHaveLength(AUTO_SELECTIONS.length);
    for (const attempt of result.attempts) {
      // Only the 8-byte frame header was read.
      expect(attempt).toMatchObject({ outcome: "no-message", messageBytes: null, bitsRead: 64 });
      expect(attempt.capacityBytes).toBeGreaterThan(0);
    }
    expect(f.revealed).toEqual([]);
  });

  test("fails for good on a missing source or bad parameters", async () => {
    const f = fixture();
    const handler = createDecodeHandler(f);
    expect(
      await code(handler(f.job("decode", crypto.randomUUID(), { method: "auto" }), f.context())),
    ).toBe("source_missing");
    const clean = await f.addImage();
    expect(await code(handler(f.job("decode", clean.id, { method: "all" }), f.context()))).toBe(
      "invalid_params",
    );
  });
});

describe("variant sources", () => {
  async function addVariant(f: ReturnType<typeof fixture>, ttlMs: number) {
    const key = newImageKey(USER);
    await f.storage.put(key, await encodePng(noise(128, 128)));
    const row = await f.images.createVariant(
      {
        userId: USER,
        storageKey: key,
        format: "png",
        width: 128,
        height: 128,
        sizeBytes: 100,
        sha256: "0".repeat(64),
      },
      { ttlMs, maxBytes: 1e9 },
    );
    return row as NonNullable<typeof row>;
  }

  test("an encode does not read a variant", async () => {
    const f = fixture();
    const variant = await addVariant(f, 60_000);
    const handler = createEncodeHandler(f);
    expect(await code(handler(f.job("encode", variant.id, { layers: [lsb] }), f.context()))).toBe(
      "source_missing",
    );
  });

  test("a decode reads a live variant but not an expired one", async () => {
    const f = fixture();
    const live = await addVariant(f, 60_000);
    const expired = await addVariant(f, 1);
    await Bun.sleep(10);
    const handler = createDecodeHandler(f);
    const result = (await handler(
      f.job("decode", live.id, { method: "auto" }),
      f.context(),
    )) as DecodeResult;
    expect(result.kind).toBe("decode");
    expect(await code(handler(f.job("decode", expired.id, { method: "auto" }), f.context()))).toBe(
      "source_missing",
    );
  });
});
