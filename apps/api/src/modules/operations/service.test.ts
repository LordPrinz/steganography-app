import { describe, expect, test } from "bun:test";
import {
  AUTO_SELECTIONS,
  decodeReceipt,
  decodeRecipe,
  decodeSalt,
  EncodeParams,
  encodeReceipt,
  encodeRecipe,
  type ImageDetail,
  MethodSelection,
} from "@stego/contracts";
import type {
  ImageRow,
  NewOperation,
  OperationRepository,
  OperationRow,
  OperationView,
} from "@stego/db";
import { createMemoryUserKeyRepository } from "@stego/db/testing";
import { createMethod, deriveImageKey } from "@stego/engine";
import { createMemoryStore, createProgressStore, type KeyValueStore } from "@stego/kv";
import { createTestMessageHandoff, TEST_KEY_ENCRYPTION_KEY } from "@stego/kv/testing";
import type { ImageService } from "../images/service.ts";
import { createKeyEnvelope } from "../keys/envelope.ts";
import { decodeKey } from "../keys/generate.ts";
import { createKeyService } from "../keys/service.ts";
import {
  AccountKeyRequiredError,
  createOperationService,
  ExperimentImageTooLargeError,
  ExperimentImageTooSmallError,
  KeyRejectedError,
  MessageTooLargeError,
  NoRecipeError,
  OperationActiveError,
  type OperationServiceDeps,
  SourceNotFoundError,
  TooManyActiveOperationsError,
  TooManyVariantsError,
} from "./service.ts";

const USER = crypto.randomUUID();
const OTHER = crypto.randomUUID();
const IMAGE_ID = crypto.randomUUID();
const silent = { error: () => {} };
const allowKeys = {
  verifyUserKey: async () => ({ ok: true as const, keyId: "k" }),
  resolveAccountKey: async () => ({ ok: false as const, error: "no_account_key" as const }),
  openVersion: async () => ({ ok: false as const, error: "key_invalid" as const }),
  markUsed: async () => {},
};

const image = { id: IMAGE_ID, user_id: USER, width: 64, height: 64 } as ImageRow;

function view(overrides: Partial<OperationView> = {}): OperationView {
  return {
    id: crypto.randomUUID(),
    user_id: USER,
    type: "decode",
    method: null,
    source_image_id: IMAGE_ID,
    result_image_id: null,
    status: "queued",
    params: {},
    result: null,
    created_at: new Date("2026-11-20T10:00:00Z"),
    error: null,
    failure_layer: null,
    ...overrides,
  };
}

function setup({
  rows = [] as OperationView[],
  create = async (): Promise<OperationRow | null> => view(),
  kv = createMemoryStore() as KeyValueStore,
  imageUrls = { get: async () => null } as Pick<ImageService, "get">,
  maxVariants = undefined as number | undefined,
  listed = [] as OperationView[],
  source = image,
  now = undefined as (() => number) | undefined,
  keys = allowKeys as OperationServiceDeps["keys"],
  findPlacementBySha = (async () => null) as OperationServiceDeps["images"]["findPlacementBySha"],
  requireAccountKey = false,
} = {}) {
  const events: string[] = [];
  const created: NewOperation[] = [];
  let lookups = 0;
  const operations: OperationRepository = {
    async createWithJob(op, limit) {
      events.push("create");
      created.push(op);
      const row = await create();
      if (row) events.push("committed");
      return row && { ...row, id: op.id, ...limit };
    },
    async findOwned(userId, id) {
      lookups++;
      return rows.find((row) => row.id === id && row.user_id === userId) ?? null;
    },
    async listPage() {
      return { operations: listed, next: null };
    },
    async deleteFinishedOwned(userId, id) {
      const row = rows.find((r) => r.id === id && r.user_id === userId);
      return row?.status === "succeeded" || row?.status === "failed";
    },
    async attachResultImage() {},
  };
  const service = createOperationService({
    operations,
    images: {
      findOwned: async (userId, id) => (userId === USER && id === IMAGE_ID ? source : null),
      findPlacementBySha,
    },
    imageUrls,
    handoff: createTestMessageHandoff(kv),
    keys,
    requireAccountKey,
    wake: { notify: async () => void events.push("notify") },
    kv,
    progress: createProgressStore(kv),
    maxVariants,
    now,
    log: silent,
  });
  return {
    service,
    events,
    kv,
    created,
    lookups: () => lookups,
    handoff: createTestMessageHandoff(kv),
  };
}

describe("wake-up", () => {
  test("is sent after the enqueue transaction committed", async () => {
    const { service, events } = setup();
    await service.decode(USER, { imageId: IMAGE_ID, method: "auto" });
    expect(events).toEqual(["create", "committed", "notify"]);
  });

  test("is not sent when the enqueue fails", async () => {
    const { service, events } = setup({
      create: async () => {
        throw new Error("database down");
      },
    });
    await expect(service.decode(USER, { imageId: IMAGE_ID, method: "auto" })).rejects.toThrow(
      "database down",
    );
    expect(events).toEqual(["create"]);
  });

  test("is not sent when the user is at the active cap", async () => {
    const { service, events } = setup({ create: async () => null });
    await expect(service.decode(USER, { imageId: IMAGE_ID, method: "auto" })).rejects.toThrow(
      TooManyActiveOperationsError,
    );
    expect(events).toEqual(["create"]);
  });

  test("is not sent for a request that never reaches the queue", async () => {
    const { service, events } = setup();
    await expect(service.decode(OTHER, { imageId: IMAGE_ID, method: "auto" })).rejects.toThrow();
    expect(events).toEqual([]);
  });
});

describe("message hand-off", () => {
  test("drops the message when the enqueue fails", async () => {
    const kv = createMemoryStore();
    const { service, handoff } = setup({
      kv,
      create: async () => {
        throw new Error("database down");
      },
    });
    const keys: string[] = [];
    const set = kv.set;
    kv.set = (key, value, ttl) => {
      keys.push(key);
      return set(key, value, ttl);
    };
    await expect(
      service.encode(USER, {
        imageId: IMAGE_ID,
        layers: [{ method: MethodSelection.parse({ id: "lsb" }), message: "hello" }],
      }),
    ).rejects.toThrow("database down");
    const [key] = keys;
    expect(key).toMatch(/^op:[0-9a-f-]{36}:message$/);
    expect(await handoff.getMessages((key as string).split(":")[1] as string)).toBeNull();
  });
});

describe("remove", () => {
  test("forgets the cached view of a deleted operation", async () => {
    const row = view({ status: "succeeded" });
    const { service, kv } = setup({ rows: [row] });
    await service.get(USER, row.id);
    expect(await kv.get(`op:${row.id}:view`)).not.toBeNull();
    expect(await service.remove(USER, row.id)).toBe(true);
    expect(await kv.get(`op:${row.id}:view`)).toBeNull();
  });

  test("drops the revealed message of a deleted operation", async () => {
    const row = view({ status: "succeeded" });
    const { service, handoff } = setup({ rows: [row] });
    await handoff.putRevealed(row.id, { lsb: "hidden text" });
    await service.remove(USER, row.id);
    expect(await handoff.getRevealed(row.id)).toBeNull();
  });

  test("still deletes when the key-value store is down", async () => {
    const down: KeyValueStore = {
      ...createMemoryStore(),
      del: async () => {
        throw new Error("redis down");
      },
    };
    const row = view({ status: "succeeded" });
    const { service } = setup({ rows: [row], kv: down });
    expect(await service.remove(USER, row.id)).toBe(true);
  });

  test("is false for a missing or foreign operation and leaves the cache alone", async () => {
    const row = view({ status: "succeeded" });
    const { service, kv } = setup({ rows: [row] });
    await service.get(USER, row.id);
    expect(await service.remove(OTHER, row.id)).toBe(false);
    expect(await service.remove(USER, crypto.randomUUID())).toBe(false);
    expect(await kv.get(`op:${row.id}:view`)).not.toBeNull();
  });

  test("refuses an operation that is queued or running", async () => {
    const row = view({ status: "running" });
    const { service } = setup({ rows: [row] });
    await expect(service.remove(USER, row.id)).rejects.toThrow(OperationActiveError);
  });
});

describe("polling", () => {
  test("serves a finished operation from the cache after the first read", async () => {
    const row = view({
      status: "succeeded",
      result: { kind: "decode", attempts: [], detected: null },
    });
    const { service, lookups } = setup({ rows: [row] });
    const first = await service.get(USER, row.id);
    const second = await service.get(USER, row.id);
    expect(second).toEqual(first as NonNullable<typeof first>);
    expect(first).toMatchObject({ status: "succeeded", result: { kind: "decode" } });
    expect(lookups()).toBe(1);
  });

  test("does not cache an operation that can still change", async () => {
    const row = view({ status: "running" });
    const { service, lookups } = setup({ rows: [row] });
    await service.get(USER, row.id);
    await service.get(USER, row.id);
    expect(lookups()).toBe(2);
  });

  test("a cached operation is not shown to another user", async () => {
    const row = view({ status: "failed", error: "message_expired" });
    const { service, lookups } = setup({ rows: [row] });
    expect(await service.get(USER, row.id)).toMatchObject({ error: "message_expired" });
    expect(await service.get(OTHER, row.id)).toBeNull();
    expect(lookups()).toBe(1);
  });

  test("shows an error code only once the operation failed", async () => {
    const retrying = view({ status: "queued", error: "internal_error" });
    const { service } = setup({ rows: [retrying] });
    expect(await service.get(USER, retrying.id)).toMatchObject({ error: null });
  });

  test("falls back to the database when the cache is down", async () => {
    const down: KeyValueStore = {
      ...createMemoryStore(),
      get: async () => {
        throw new Error("redis down");
      },
      set: async () => {
        throw new Error("redis down");
      },
    };
    const row = view({ status: "succeeded" });
    const { service } = setup({ rows: [row], kv: down });
    expect(await service.get(USER, row.id)).toMatchObject({ status: "succeeded" });
  });

  test("returns the revealed message while its key lives, never from the cache", async () => {
    const row = view({ status: "succeeded" });
    const { service, handoff } = setup({ rows: [row] });
    expect(await service.get(USER, row.id)).toMatchObject({ revealed: null });
    await handoff.putRevealed(row.id, { lsb: "hidden text" });
    expect(await service.get(USER, row.id)).toMatchObject({ revealed: { lsb: "hidden text" } });
    expect(await service.get(OTHER, row.id)).toBeNull();
  });

  test("shows a revealed message only for a succeeded decode", async () => {
    const row = view({ type: "encode", status: "succeeded" });
    const { service, handoff } = setup({ rows: [row] });
    await handoff.putRevealed(row.id, { lsb: "hidden text" });
    expect(await service.get(USER, row.id)).toMatchObject({ revealed: null });
  });
});

describe("failed layer", () => {
  test("is shown for a failed operation only", async () => {
    const failed = view({ status: "failed", error: "layer_conflict", failure_layer: 2 });
    const retrying = view({ status: "queued", error: "layer_conflict", failure_layer: 2 });
    const { service } = setup({ rows: [failed, retrying], listed: [failed, retrying] });
    expect(await service.get(USER, failed.id)).toMatchObject({
      error: "layer_conflict",
      failedLayer: 2,
    });
    expect(await service.get(USER, retrying.id)).toMatchObject({ error: null, failedLayer: null });
    const page = await service.list(USER, { limit: 10 });
    expect(page.operations.map((o) => o.failedLayer)).toEqual([2, null]);
  });
});

describe("method selections", () => {
  test("every selection the contract accepts builds in the engine", () => {
    for (const selection of AUTO_SELECTIONS) expect(() => createMethod(selection)).not.toThrow();
    for (const selection of [
      { id: "lsb", params: { bitsPerChannel: 8 }, ecc: { code: "hamming74" } },
      { id: "dct-koch-zhao", params: { strength: 1024 }, ecc: { code: "repetition", factor: 15 } },
      {
        id: "dct-koch-zhao",
        params: {
          pair: [
            [7, 7],
            [0, 1],
          ],
        },
      },
      { id: "dwt-qim", params: { band: "HL", level: 6, step: 255 } },
      { id: "dwt-qim", params: { band: "LH", level: 1, step: 4.5 } },
    ]) {
      expect(() => createMethod(MethodSelection.parse(selection))).not.toThrow();
    }
  });

  test("the contract refuses what the engine refuses", () => {
    for (const selection of [
      { id: "dwt-qim", params: { level: 7, step: 255 } },
      { id: "dwt-qim", params: { level: 1, step: 4 } },
      {
        id: "dct-koch-zhao",
        params: {
          pair: [
            [1, 1],
            [1, 1],
          ],
        },
      },
      { id: "lsb", params: { bitsPerChannel: 0 } },
    ]) {
      expect(MethodSelection.safeParse(selection).success).toBe(false);
    }
  });
});

describe("experiment", () => {
  const lsbB = (scenarios: unknown[][], message = "hi") =>
    ({
      mode: "B",
      imageId: IMAGE_ID,
      message,
      method: MethodSelection.parse({ id: "lsb" }),
      scenarios,
    }) as Parameters<ReturnType<typeof setup>["service"]["experiment"]>[1];

  test("refuses more variants than allowed before looking at capacity", async () => {
    const { service, events } = setup({ maxVariants: 10 });
    const error = await service
      .experiment(USER, { mode: "A", imageId: IMAGE_ID, message: "hi" })
      .catch((e) => e);
    expect(error).toBeInstanceOf(TooManyVariantsError);
    expect(error).toMatchObject({ variants: 33, maxVariants: 10 });
    await expect(service.experiment(USER, lsbB([[], [], []]))).resolves.toBeDefined();
    expect(events).toContain("create");
  });

  test("refuses an image over the pixel limit and one that is not the user's", async () => {
    const big = { ...image, width: 1025, height: 1024 } as ImageRow;
    const { service } = setup();
    const huge = createOperationService({
      operations: {} as OperationRepository,
      images: { findOwned: async () => big, findPlacementBySha: async () => null },
      imageUrls: { get: async () => null },
      handoff: createTestMessageHandoff(createMemoryStore()),
      keys: allowKeys,
      wake: { notify: async () => {} },
      kv: createMemoryStore(),
      progress: createProgressStore(createMemoryStore()),
      log: silent,
    });
    await expect(huge.experiment(USER, lsbB([[]]))).rejects.toThrow(ExperimentImageTooLargeError);
    await expect(service.experiment(OTHER, lsbB([[]]))).rejects.toThrow(SourceNotFoundError);
  });

  test("names the method that cannot hold the message and drops nothing in Redis", async () => {
    const kv = createMemoryStore();
    const { service, events } = setup({ kv });
    const error = await service
      .experiment(USER, { mode: "A", imageId: IMAGE_ID, message: "hi" })
      .catch((e) => e);
    // 64 x 64 holds an LSB frame, but not one in the DCT's 64 bits.
    expect(error).toBeInstanceOf(MessageTooLargeError);
    expect(error).toMatchObject({ needed: 2, available: 0, method: "dct-koch-zhao" });
    expect(events).toEqual([]);
  });

  test("stores the expanded lists, the method of mode B and no message", async () => {
    let stored: NewOperation | undefined;
    const spy = createOperationService({
      operations: {
        createWithJob: async (op: NewOperation) => {
          stored = op;
          return view({ id: op.id });
        },
      } as unknown as OperationRepository,
      images: { findOwned: async () => image, findPlacementBySha: async () => null },
      imageUrls: { get: async () => null },
      handoff: createTestMessageHandoff(createMemoryStore()),
      keys: allowKeys,
      wake: { notify: async () => {} },
      kv: createMemoryStore(),
      progress: createProgressStore(createMemoryStore()),
      log: silent,
    });
    await spy.experiment(USER, lsbB([[], [{ type: "blur", sigma: 1 }]], "very secret"));
    expect(stored).toMatchObject({ type: "experiment", method: "lsb", sourceImageId: IMAGE_ID });
    expect(stored?.params).toEqual({
      mode: "B",
      methods: [{ id: "lsb", params: { bitsPerChannel: 1 } }],
      scenarios: [[], [{ type: "blur", sigma: 1 }]],
    });
    expect(JSON.stringify(stored)).not.toContain("secret");
  });

  describe("getExperiment", () => {
    const variantImage = (id: string) => ({ id, url: `https://files.test/${id}` }) as ImageDetail;
    const variantResult = (ids: (string | null)[]) => ({
      kind: "experiment",
      mode: "B",
      messageBytes: 2,
      methods: [],
      aggregates: [],
      variants: ids.map((imageId) => ({
        method: "lsb",
        ecc: null,
        scenario: [],
        label: "none",
        success: true,
        ber: 0,
        channelBer: null,
        psnr: 40,
        ssim: 1,
        timeMs: 1,
        imageId,
      })),
    });

    test("is null for another user's operation and for other types", async () => {
      const mine = view({ type: "experiment" });
      const decode = view({ type: "decode" });
      const { service } = setup({ rows: [mine, decode] });
      expect(await service.getExperiment(OTHER, mine.id)).toBeNull();
      expect(await service.getExperiment(USER, decode.id)).toBeNull();
      expect(await service.getExperiment(USER, crypto.randomUUID())).toBeNull();
      expect(await service.getExperiment(USER, mine.id)).toMatchObject({ id: mine.id });
    });

    test("shows progress only while queued or running", async () => {
      const kv = createMemoryStore();
      const running = view({ type: "experiment", status: "running" });
      const done = view({ type: "experiment", status: "succeeded" });
      const { service } = setup({ kv, rows: [running, done] });
      const progress = createProgressStore(kv);
      await progress.put(running.id, { done: 4, total: 33 });
      await progress.put(done.id, { done: 33, total: 33 });
      expect((await service.getExperiment(USER, running.id))?.progress).toEqual({
        done: 4,
        total: 33,
      });
      expect((await service.getExperiment(USER, done.id))?.progress).toBeNull();
    });

    test("presigns the variants that still exist and leaves out the rest", async () => {
      const [a, b, gone] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
      const row = view({
        type: "experiment",
        status: "succeeded",
        result: variantResult([a, b, gone, null, a]),
      });
      const { service } = setup({
        rows: [row],
        imageUrls: { get: async (_user, id) => (id === gone ? null : variantImage(id)) },
      });
      const experiment = await service.getExperiment(USER, row.id);
      expect(Object.keys(experiment?.variantImages ?? {}).sort()).toEqual([a, b].sort());
      expect(experiment?.variantImages[a]?.url).toBe(`https://files.test/${a}`);
      expect(experiment).not.toHaveProperty("resultImageId");
    });

    test("caches a finished experiment but presigns fresh URLs every time", async () => {
      const id = crypto.randomUUID();
      const row = view({
        type: "experiment",
        status: "succeeded",
        result: variantResult([id]),
      });
      let presigned = 0;
      const { service, lookups } = setup({
        rows: [row],
        imageUrls: {
          get: async (_user, imageId) => {
            presigned++;
            return variantImage(imageId);
          },
        },
      });
      await service.getExperiment(USER, row.id);
      await service.getExperiment(USER, row.id);
      expect(lookups()).toBe(1);
      expect(presigned).toBe(2);
    });
  });

  test("the history list leaves out variants and aggregates, keeping the rest of the result", async () => {
    const full = {
      kind: "experiment",
      mode: "A",
      messageBytes: 2,
      methods: [],
      aggregates: [
        {
          method: "lsb",
          ecc: null,
          attack: "none",
          strength: null,
          label: "none",
          successRate: 1,
          meanBer: 0,
          variants: 1,
        },
      ],
      variants: [
        {
          method: "lsb",
          ecc: null,
          scenario: [],
          label: "none",
          success: true,
          ber: 0,
          channelBer: null,
          psnr: 40,
          ssim: 1,
          timeMs: 1,
          imageId: null,
        },
      ],
    };
    const row = view({ type: "experiment", status: "succeeded", result: full });
    const { service } = setup({ listed: [row], rows: [row] });
    const page = await service.list(USER, { limit: 10 });
    expect(page.operations[0]?.result).toEqual({
      kind: "experiment",
      mode: "A",
      messageBytes: 2,
      methods: [],
    });
    // The experiment endpoint still has all of it.
    const experiment = await service.getExperiment(USER, row.id);
    expect(experiment?.result).toMatchObject({ variants: [{}], aggregates: [{}] });
  });

  test("refuses a variant as the source of an encode or an experiment, not of a decode", async () => {
    const variant = { ...image, kind: "variant" } as ImageRow;
    const { service } = setup({ source: variant });
    await expect(
      service.encode(USER, {
        imageId: IMAGE_ID,
        layers: [{ method: MethodSelection.parse({ id: "lsb" }), message: "hi" }],
      }),
    ).rejects.toThrow(SourceNotFoundError);
    await expect(service.experiment(USER, lsbB([[]]))).rejects.toThrow(SourceNotFoundError);
    await expect(
      service.decode(USER, { imageId: IMAGE_ID, method: "auto" }),
    ).resolves.toBeDefined();
  });

  test("refuses an expired variant even for a decode", async () => {
    const expiresAt = new Date("2026-11-20T12:00:00Z");
    const variant = { ...image, kind: "variant", expires_at: expiresAt } as ImageRow;
    const at = (ms: number) => setup({ source: variant, now: () => ms });
    const live = at(expiresAt.getTime() - 1);
    await expect(
      live.service.decode(USER, { imageId: IMAGE_ID, method: "auto" }),
    ).resolves.toBeDefined();
    const gone = at(expiresAt.getTime());
    await expect(gone.service.decode(USER, { imageId: IMAGE_ID, method: "auto" })).rejects.toThrow(
      SourceNotFoundError,
    );
  });

  test("refuses an image with a side under 11 pixels", async () => {
    const { service } = setup({ source: { ...image, width: 10, height: 64 } as ImageRow });
    await expect(service.experiment(USER, lsbB([[]]))).rejects.toThrow(
      ExperimentImageTooSmallError,
    );
  });
});

describe("keyed operations", () => {
  async function withKey() {
    const keyService = createKeyService({ keys: createMemoryUserKeyRepository() });
    const issued = await keyService.issue(USER);
    if (issued.status !== "issued") throw new Error("expected a key");
    return { keyService, raw: issued.key.key };
  }

  test("encode hands the key to Redis only and records just keyed: true", async () => {
    const { keyService, raw } = await withKey();
    const ctx = setup({ keys: keyService });
    const accepted = await ctx.service.encode(USER, {
      imageId: IMAGE_ID,
      layers: [{ method: MethodSelection.parse({ id: "lsb" }), message: "secret" }],
      key: raw,
    });
    const stored = await ctx.handoff.getKey(accepted.id);
    expect(stored && Buffer.from(stored).toString("base64url")).toBe(raw.slice(3));
    expect(ctx.created[0]?.params).toMatchObject({ keyed: true });
    expect(JSON.stringify(ctx.created)).not.toContain(raw.slice(3));
  });

  test("decode hands over the key without messages; an unkeyed request leaves no key", async () => {
    const { keyService, raw } = await withKey();
    const ctx = setup({ keys: keyService });
    const keyed = await ctx.service.decode(USER, { imageId: IMAGE_ID, method: "auto", key: raw });
    expect(await ctx.handoff.getKey(keyed.id)).not.toBeNull();
    expect(await ctx.handoff.getMessages(keyed.id)).toBeNull();
    expect(ctx.created[0]?.params).toEqual({ method: "auto", keyed: true });
    const plain = await ctx.service.decode(USER, { imageId: IMAGE_ID, method: "auto" });
    expect(await ctx.handoff.getKey(plain.id)).toBeNull();
    expect(ctx.created[1]?.params).toEqual({ method: "auto" });
  });

  test("refuses an unknown and a revoked key before queuing anything", async () => {
    const { keyService, raw } = await withKey();
    const ctx = setup({ keys: keyService });
    const request = (key: string) => ({ imageId: IMAGE_ID, method: "auto" as const, key });
    await expect(ctx.service.decode(USER, request(`sk_${"A".repeat(43)}`))).rejects.toBeInstanceOf(
      KeyRejectedError,
    );
    await keyService.revoke(USER);
    await expect(ctx.service.decode(USER, request(raw))).rejects.toMatchObject({
      code: "key_revoked",
    });
    expect(ctx.created).toEqual([]);
  });

  test("a typed key is the caller's own, on decode as on encode (ADR 10)", async () => {
    const repo = createMemoryUserKeyRepository();
    const keyService = createKeyService({ keys: repo });
    const issued = await keyService.issue(OTHER);
    if (issued.status !== "issued") throw new Error("expected a key");
    const ctx = setup({ keys: keyService });
    await expect(
      ctx.service.decode(USER, { imageId: IMAGE_ID, method: "auto", key: issued.key.key }),
    ).rejects.toMatchObject({ code: "key_invalid" });
    await expect(
      ctx.service.encode(USER, {
        imageId: IMAGE_ID,
        layers: [{ method: MethodSelection.parse({ id: "lsb" }), message: "x" }],
        key: issued.key.key,
      }),
    ).rejects.toMatchObject({ code: "key_invalid" });
    expect(ctx.created).toEqual([]);
    expect((await repo.findActiveByUser(OTHER))?.last_used_at).toBeNull();
  });

  test("checks the key before looking at the image", async () => {
    const { keyService } = await withKey();
    const ctx = setup({ keys: keyService });
    const missing = crypto.randomUUID();
    const bad = `sk_${"A".repeat(43)}`;
    await expect(
      ctx.service.decode(USER, { imageId: missing, method: "auto", key: bad }),
    ).rejects.toBeInstanceOf(KeyRejectedError);
    await expect(
      ctx.service.encode(USER, {
        imageId: missing,
        layers: [{ method: MethodSelection.parse({ id: "lsb" }), message: "x" }],
        key: bad,
      }),
    ).rejects.toBeInstanceOf(KeyRejectedError);
  });

  test("drops the key when the operation is not created", async () => {
    const { keyService, raw } = await withKey();
    const ctx = setup({ keys: keyService, create: async () => null });
    await expect(
      ctx.service.decode(USER, { imageId: IMAGE_ID, method: "auto", key: raw }),
    ).rejects.toBeInstanceOf(TooManyActiveOperationsError);
    expect(await ctx.kv.get(`op:${(ctx.created[0] as NewOperation).id}:key`)).toBeNull();
  });
});

describe("account key placement (ADR 12)", () => {
  const lsbLayer = (message = "secret") => [
    { method: MethodSelection.parse({ id: "lsb" }), message },
  ];
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

  async function withAccountKey() {
    const repo = createMemoryUserKeyRepository();
    const keyService = createKeyService({
      keys: repo,
      envelope: createKeyEnvelope(TEST_KEY_ENCRYPTION_KEY),
    });
    const issued = await keyService.issue(USER);
    if (issued.status !== "issued") throw new Error("expected a key");
    const keyId = (await repo.findActiveByUser(USER))?.id as string;
    return {
      keyService,
      repo,
      keyId,
      raw: issued.key.key,
      userKey: decodeKey(issued.key.key) as Uint8Array,
    };
  }

  test("encode without a key uses the account key with a fresh salt; only the image key reaches Redis", async () => {
    const { keyService, keyId, raw, userKey } = await withAccountKey();
    const ctx = setup({ keys: keyService });
    const first = await ctx.service.encode(USER, { imageId: IMAGE_ID, layers: lsbLayer() });
    const second = await ctx.service.encode(USER, { imageId: IMAGE_ID, layers: lsbLayer() });

    const params = ctx.created.map((op) => EncodeParams.parse(op.params));
    expect(params[0]).toMatchObject({ keyed: true, placement: { keyId } });
    const [saltA, saltB] = params.map((p) => decodeSalt(p.placement?.salt ?? "") as Uint8Array);
    expect(saltA).toHaveLength(16);
    expect(b64(saltA as Uint8Array)).not.toBe(b64(saltB as Uint8Array));

    const handedA = await ctx.handoff.getKey(first.id);
    expect(handedA).toEqual(deriveImageKey(userKey, saltA as Uint8Array));
    expect(await ctx.handoff.getKey(second.id)).toEqual(
      deriveImageKey(userKey, saltB as Uint8Array),
    );
    expect(b64(handedA as Uint8Array)).not.toBe(b64(userKey));

    // Neither the user key nor an image key is in what Postgres gets.
    const stored = JSON.stringify(ctx.created);
    for (const secret of [raw.slice(3), b64(userKey), b64(handedA as Uint8Array)]) {
      expect(stored).not.toContain(secret);
      expect(stored).not.toContain(Buffer.from(secret, "base64url").toString("hex"));
    }
  });

  test("a typed key keeps the legacy path: the raw key, no placement", async () => {
    const { keyService, raw, userKey } = await withAccountKey();
    const ctx = setup({ keys: keyService });
    const accepted = await ctx.service.encode(USER, {
      imageId: IMAGE_ID,
      layers: lsbLayer(),
      key: raw,
    });
    expect(ctx.created[0]?.params).toEqual({
      layers: [MethodSelection.parse({ id: "lsb" })],
      keyed: true,
    });
    expect(await ctx.handoff.getKey(accepted.id)).toEqual(userKey);
  });

  test("without an account key, encode runs unkeyed unless the flag requires one", async () => {
    const legacy = createKeyService({ keys: createMemoryUserKeyRepository() });
    await legacy.issue(USER);
    const ctx = setup({ keys: legacy });
    const accepted = await ctx.service.encode(USER, { imageId: IMAGE_ID, layers: lsbLayer() });
    expect(ctx.created[0]?.params).toEqual({ layers: [MethodSelection.parse({ id: "lsb" })] });
    expect(await ctx.handoff.getKey(accepted.id)).toBeNull();

    const strict = setup({ keys: legacy, requireAccountKey: true });
    await expect(
      strict.service.encode(USER, { imageId: IMAGE_ID, layers: lsbLayer() }),
    ).rejects.toBeInstanceOf(AccountKeyRequiredError);
    expect(strict.created).toEqual([]);
  });

  const salt = Uint8Array.from({ length: 16 }, (_, i) => i * 3);

  test("decode takes the placement from the image row, then a copy with the same bytes, then a receipt", async () => {
    const { keyService, keyId, userKey } = await withAccountKey();
    const expected = deriveImageKey(userKey, salt);
    const placed = {
      ...image,
      sha256: "s",
      placement_salt: salt,
      placement_key_id: keyId,
    } as ImageRow;
    const plain = {
      ...image,
      sha256: "s",
      placement_salt: null,
      placement_key_id: null,
    } as ImageRow;

    const fromRow = setup({ keys: keyService, source: placed });
    const a = await fromRow.service.decode(USER, { imageId: IMAGE_ID, method: "auto" });
    expect(await fromRow.handoff.getKey(a.id)).toEqual(expected);
    expect(fromRow.created[0]?.params).toEqual({
      method: "auto",
      keyed: true,
      placement: { keyId, salt: b64(salt) },
    });

    const fromCopy = setup({
      keys: keyService,
      source: plain,
      findPlacementBySha: async (userId, sha) =>
        userId === USER && sha === "s" ? { keyId, salt } : null,
    });
    const b = await fromCopy.service.decode(USER, { imageId: IMAGE_ID, method: "auto" });
    expect(await fromCopy.handoff.getKey(b.id)).toEqual(expected);

    const fromReceipt = setup({ keys: keyService, source: plain });
    const receipt = encodeReceipt({ keyId, salt: b64(salt) });
    const c = await fromReceipt.service.decode(USER, {
      imageId: IMAGE_ID,
      method: "auto",
      receipt,
    });
    expect(await fromReceipt.handoff.getKey(c.id)).toEqual(expected);

    // Nothing recorded and no receipt: unkeyed, like a clean image.
    const none = setup({ keys: keyService, source: plain });
    const d = await none.service.decode(USER, { imageId: IMAGE_ID, method: "auto" });
    expect(await none.handoff.getKey(d.id)).toBeNull();
    expect(none.created[0]?.params).toEqual({ method: "auto" });
  });

  test("a recorded placement wins over a typed key", async () => {
    const { keyService, keyId, raw, userKey } = await withAccountKey();
    const placed = { ...image, placement_salt: salt, placement_key_id: keyId } as ImageRow;
    const ctx = setup({ keys: keyService, source: placed });
    const accepted = await ctx.service.decode(USER, {
      imageId: IMAGE_ID,
      method: "auto",
      key: raw,
    });
    expect(await ctx.handoff.getKey(accepted.id)).toEqual(deriveImageKey(userKey, salt));
  });

  test("another user's receipt is key_invalid, a revoked one key_revoked, and nothing is queued", async () => {
    const { keyService, keyId } = await withAccountKey();
    const plain = { ...image, placement_salt: null, placement_key_id: null } as ImageRow;
    const receipt = encodeReceipt({ keyId, salt: b64(salt) });

    // OTHER has an account key of their own; USER's receipt still names nothing of theirs.
    await keyService.issue(OTHER);
    const ctx = setup({ keys: keyService, source: { ...plain, user_id: OTHER } as ImageRow });
    const otherCtx = createOperationService({
      operations: {} as OperationRepository,
      images: {
        findOwned: async () => ({ ...plain, user_id: OTHER }) as ImageRow,
        findPlacementBySha: async () => null,
      },
      imageUrls: { get: async () => null },
      handoff: createTestMessageHandoff(createMemoryStore()),
      keys: keyService,
      wake: { notify: async () => {} },
      kv: createMemoryStore(),
      progress: createProgressStore(createMemoryStore()),
      log: silent,
    });
    await expect(
      otherCtx.decode(OTHER, { imageId: IMAGE_ID, method: "auto", receipt }),
    ).rejects.toMatchObject({ code: "key_invalid" });
    const unknown = encodeReceipt({ keyId: crypto.randomUUID(), salt: b64(salt) });
    const own = setup({ keys: keyService, source: plain });
    await expect(
      own.service.decode(USER, { imageId: IMAGE_ID, method: "auto", receipt: unknown }),
    ).rejects.toMatchObject({ code: "key_invalid" });

    // A receipt of a format this build does not read is refused the same way.
    const raw = Buffer.from(receipt.slice(3), "base64url");
    raw[0] = 9;
    await expect(
      own.service.decode(USER, {
        imageId: IMAGE_ID,
        method: "auto",
        receipt: `rc_${raw.toString("base64url")}`,
      }),
    ).rejects.toMatchObject({ code: "key_invalid" });

    await keyService.revoke(USER);
    await expect(
      own.service.decode(USER, { imageId: IMAGE_ID, method: "auto", receipt }),
    ).rejects.toMatchObject({ code: "key_revoked" });
    expect(own.created).toEqual([]);
    expect(ctx.created).toEqual([]);
    expect(decodeReceipt(receipt)?.keyId).toBe(keyId);
  });

  /** OTHER hid an image with the account key; USER got its recipe from them (ADR 13). */
  async function sharedByOther() {
    const repo = createMemoryUserKeyRepository();
    const keyService = createKeyService({
      keys: repo,
      envelope: createKeyEnvelope(TEST_KEY_ENCRYPTION_KEY),
    });
    const issued = await keyService.issue(OTHER);
    if (issued.status !== "issued") throw new Error("expected a key");
    const keyId = (await repo.findActiveByUser(OTHER))?.id as string;
    const userKey = decodeKey(issued.key.key) as Uint8Array;
    const placement = { keyId, salt: b64(salt) };
    const recipe = encodeRecipe({ placement, imageKey: deriveImageKey(userKey, salt) });
    const plain = { ...image, placement_salt: null, placement_key_id: null } as ImageRow;
    const ctx = setup({ keys: keyService, source: plain });
    const request = (extra: { recipe?: string; receipt?: string; key?: string }) => ({
      imageId: IMAGE_ID,
      method: "auto" as const,
      ...extra,
    });
    return { repo, keyService, keyId, userKey, placement, recipe, ctx, request, issued };
  }

  test("a recipe alone reveals the image it was made for, whoever hid it", async () => {
    const { repo, keyId, userKey, placement, recipe, ctx, request } = await sharedByOther();
    const accepted = await ctx.service.decode(USER, request({ recipe }));
    expect(await ctx.handoff.getKey(accepted.id)).toEqual(deriveImageKey(userKey, salt));
    expect(ctx.created[0]?.params).toEqual({ method: "auto", keyed: true, placement });
    // The owner's key page shows the use; nothing secret reaches Postgres.
    expect((await repo.findById(keyId))?.last_used_at).toBeInstanceOf(Date);
    const stored = JSON.stringify(ctx.created);
    expect(stored).not.toContain(recipe.slice(3));
    expect(stored).not.toContain(b64(deriveImageKey(userKey, salt)));
  });

  test("a forged recipe is key_invalid and does not count as a use", async () => {
    const { repo, keyId, userKey, placement, recipe, ctx, request } = await sharedByOther();
    // The right version and salt with a made-up image key.
    const forged = encodeRecipe({ placement, imageKey: new Uint8Array(32).fill(1) });
    // A real image key moved to another salt.
    const moved = encodeRecipe({
      placement: { keyId, salt: b64(new Uint8Array(16).fill(9)) },
      imageKey: deriveImageKey(userKey, salt),
    });
    const unknown = encodeRecipe({
      placement: { keyId: crypto.randomUUID(), salt: placement.salt },
      imageKey: deriveImageKey(userKey, salt),
    });
    const raw = Buffer.from(recipe.slice(3), "base64url");
    raw[0] = 9;
    for (const bad of [forged, moved, unknown, `rp_${raw.toString("base64url")}`]) {
      await expect(ctx.service.decode(USER, request({ recipe: bad }))).rejects.toMatchObject({
        code: "key_invalid",
      });
    }
    // The receipt names a version that is not the caller's, and the owner's key is not theirs to type.
    await expect(
      ctx.service.decode(USER, request({ receipt: encodeReceipt(placement) })),
    ).rejects.toMatchObject({ code: "key_invalid" });
    expect(ctx.created).toEqual([]);
    expect((await repo.findById(keyId))?.last_used_at).toBeNull();
  });

  test("a recipe decode refused at the queue does not count as a use", async () => {
    const { repo, keyService, keyId, recipe } = await sharedByOther();
    const plain = { ...image, placement_salt: null, placement_key_id: null } as ImageRow;
    const full = setup({ keys: keyService, source: plain, create: async () => null });
    await expect(
      full.service.decode(USER, { imageId: IMAGE_ID, method: "auto", recipe }),
    ).rejects.toBeInstanceOf(TooManyActiveOperationsError);
    expect((await repo.findById(keyId))?.last_used_at).toBeNull();
  });

  test("a recipe outlives a rotation and dies with a revoke", async () => {
    const { keyService, recipe, ctx, request } = await sharedByOther();
    await keyService.rotate(OTHER);
    await ctx.service.decode(USER, request({ recipe }));
    await keyService.revoke(OTHER);
    await expect(ctx.service.decode(USER, request({ recipe }))).rejects.toMatchObject({
      code: "key_revoked",
    });
    expect(ctx.created).toHaveLength(1);
  });

  test("the caller's own placement wins over a recipe", async () => {
    const { keyService, keyId, userKey } = await withAccountKey();
    const placed = { ...image, placement_salt: salt, placement_key_id: keyId } as ImageRow;
    const ctx = setup({ keys: keyService, source: placed });
    const { recipe } = await sharedByOther();
    const accepted = await ctx.service.decode(USER, {
      imageId: IMAGE_ID,
      method: "auto",
      recipe,
    });
    expect(await ctx.handoff.getKey(accepted.id)).toEqual(deriveImageKey(userKey, salt));
  });

  test("recipe: the owner gets one for an account-key image, derived and never stored", async () => {
    const { keyService, keyId, userKey } = await withAccountKey();
    const placed = { ...image, placement_salt: salt, placement_key_id: keyId } as ImageRow;
    const ctx = setup({ keys: keyService, source: placed });
    const recipe = await ctx.service.recipe(USER, IMAGE_ID);
    expect(decodeRecipe(recipe)).toEqual({
      placement: { keyId, salt: b64(salt) },
      imageKey: deriveImageKey(userKey, salt),
    });
    // Asking for a recipe writes nothing.
    expect(ctx.created).toEqual([]);

    const plain = setup({
      keys: keyService,
      source: { ...image, placement_salt: null, placement_key_id: null } as ImageRow,
    });
    await expect(plain.service.recipe(USER, IMAGE_ID)).rejects.toBeInstanceOf(NoRecipeError);
    await expect(ctx.service.recipe(OTHER, IMAGE_ID)).rejects.toBeInstanceOf(SourceNotFoundError);

    await keyService.revoke(USER);
    await expect(ctx.service.recipe(USER, IMAGE_ID)).rejects.toMatchObject({
      code: "key_revoked",
    });
  });

  test("recipe: an image row naming someone else's version gives nothing", async () => {
    const { keyService, keyId } = await sharedByOther();
    const placed = { ...image, placement_salt: salt, placement_key_id: keyId } as ImageRow;
    const ctx = setup({ keys: keyService, source: placed });
    await expect(ctx.service.recipe(USER, IMAGE_ID)).rejects.toMatchObject({
      code: "key_invalid",
    });
  });

  test("keyed: false hides without a key; keyed: true without an account key is key_required", async () => {
    const { keyService } = await withAccountKey();
    const ctx = setup({ keys: keyService });
    const plain = await ctx.service.encode(USER, {
      imageId: IMAGE_ID,
      layers: lsbLayer(),
      keyed: false,
    });
    expect(ctx.created[0]?.params).toEqual({ layers: [MethodSelection.parse({ id: "lsb" })] });
    expect(await ctx.handoff.getKey(plain.id)).toBeNull();

    const legacy = setup({ keys: createKeyService({ keys: createMemoryUserKeyRepository() }) });
    await expect(
      legacy.service.encode(USER, { imageId: IMAGE_ID, layers: lsbLayer(), keyed: true }),
    ).rejects.toBeInstanceOf(AccountKeyRequiredError);
    const strict = setup({ keys: keyService, requireAccountKey: true });
    await expect(
      strict.service.encode(USER, { imageId: IMAGE_ID, layers: lsbLayer(), keyed: false }),
    ).rejects.toBeInstanceOf(AccountKeyRequiredError);
    expect([...legacy.created, ...strict.created]).toEqual([]);
  });

  test("after a rotation the old version's images still decode", async () => {
    const { keyService, keyId, userKey } = await withAccountKey();
    await keyService.rotate(USER);
    const placed = { ...image, placement_salt: salt, placement_key_id: keyId } as ImageRow;
    const ctx = setup({ keys: keyService, source: placed });
    const accepted = await ctx.service.decode(USER, { imageId: IMAGE_ID, method: "auto" });
    expect(await ctx.handoff.getKey(accepted.id)).toEqual(deriveImageKey(userKey, salt));
  });
});
