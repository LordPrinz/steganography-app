import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { hkdfSync } from "node:crypto";
import zlib from "node:zlib";
import {
  ApiError,
  AuthResponse,
  EncodeParams,
  encodeReceipt,
  encodeRecipe,
  OperationAccepted,
} from "@stego/contracts";
import {
  createImageRepository,
  createOperationRepository,
  createRefreshTokenRepository,
  createUserKeyRepository,
  createUserRepository,
} from "@stego/db";
import {
  createMemoryOperationRepository,
  createMemoryRefreshTokenRepository,
  createTestDatabase,
  type MemoryOperationRepository,
} from "@stego/db/testing";
import { encodePng } from "@stego/image-io";
import {
  createMemoryStore,
  createRedisStore,
  type KeyValueStore,
  MESSAGE_TTL_MS,
  REVEALED_TTL_MS,
} from "@stego/kv";
import { createTestMessageHandoff } from "@stego/kv/testing";
import { createMemoryObjectStore } from "@stego/storage";
import { RedisClient } from "bun";
import { createServer, type ServerDeps } from "./app.ts";
import { ACCESS_COOKIE, AUTH_RATE_LIMITS, REFRESH_COOKIE } from "./modules/auth/routes.ts";
import { createAccessTokens } from "./modules/auth/tokens.ts";
import { EXPERIMENT_RATE_LIMITS } from "./modules/experiments/routes.ts";
import { IMAGE_RATE_LIMITS } from "./modules/images/routes.ts";
import { decodeKey } from "./modules/keys/generate.ts";
import { KEY_RATE_LIMITS } from "./modules/keys/routes.ts";
import { OPERATION_RATE_LIMITS } from "./modules/operations/routes.ts";
import { Client } from "./testing/client.ts";
import { TEST_JWT_SECRET, TEST_ORIGIN, testServerDeps } from "./testing/server-deps.ts";

// ST-25: the security baseline of docs/DESIGN.md as executable checks, across modules. Module suites keep
// their own focused tests; this file attacks the API as a whole. Memory fakes always run; Postgres runs
// with TEST_DATABASE_URL and Redis with TEST_REDIS_URL (CI provides both).
const testDb = createTestDatabase(4);
const sql = testDb?.sql;
const redisUrl = Bun.env.TEST_REDIS_URL;
const redis = redisUrl ? new RedisClient(redisUrl) : undefined;

beforeAll(async () => {
  await testDb?.setup();
});

afterAll(async () => {
  await testDb?.teardown();
  redis?.close();
});

const SECRET = `s-${crypto.randomUUID()}-é✓`;
const lsb = { id: "lsb", params: { bitsPerChannel: 1 } };
const loopback = new Set(["127.0.0.1", "::1"]);

function pixels(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data.set([i % 256, (i * 7) % 256, (i * 13) % 256, 255], i * 4);
  }
  return { width, height, data };
}

async function errorCode(res: Response): Promise<string> {
  return ApiError.parse(await res.json()).error.code;
}

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

/** Records every key the API touches in the store, and the values it writes. */
function recordingStore(inner: KeyValueStore) {
  const keys = new Set<string>();
  const writes: { key: string; value: string; ttlMs?: number }[] = [];
  const store: KeyValueStore = {
    get: (key) => inner.get(key),
    async set(key, value, ttlMs) {
      keys.add(key);
      writes.push({ key, value, ttlMs });
      return inner.set(key, value, ttlMs);
    },
    del: (key) => inner.del(key),
    async increment(key, ttlMs) {
      keys.add(key);
      return inner.increment(key, ttlMs);
    },
    ping: () => inner.ping(),
  };
  return { store, keys, writes };
}

interface KvBackend {
  name: string;
  /** A fresh store, isolated from every other test. */
  make(): { kv: KeyValueStore; prefix: string };
}

const kvBackends: KvBackend[] = [
  { name: "memory", make: () => ({ kv: createMemoryStore(), prefix: "" }) },
];
if (redis) {
  kvBackends.push({
    name: "redis",
    make: () => {
      const prefix = `sectest:${crypto.randomUUID()}:`;
      return { kv: createRedisStore(redis, { prefix }), prefix };
    },
  });
}

const kvNamed = kvBackends.map((backend) => [backend.name, backend] as const);

const dbBackends: [string, () => Promise<Partial<ServerDeps>>][] = [
  ["memory", async () => ({ operations: createMemoryOperationRepository() })],
];
if (sql) {
  dbBackends.push([
    "postgres",
    async () => {
      await sql`TRUNCATE users CASCADE`;
      return {
        users: createUserRepository(sql),
        refreshTokens: createRefreshTokenRepository(sql),
        images: createImageRepository(sql),
        operations: createOperationRepository(sql),
        userKeys: createUserKeyRepository(sql),
      };
    },
  ]);
}

/** The shared test client plus raw uploads with a chosen file name and type. */
class TestClient extends Client {
  upload(bytes: Uint8Array | string, { name = "photo.png", type = "image/png" } = {}) {
    const form = new FormData();
    form.set("file", new File([bytes as Uint8Array<ArrayBuffer>], name, { type }));
    return this.request("POST", "/images", { body: form });
  }
}

async function boot(overrides: Partial<ServerDeps> = {}) {
  const deps = testServerDeps(overrides);
  const server = createServer(deps);
  servers.push(server);
  const client = async (email: string) => {
    const c = new TestClient(server.url, email);
    await c.signIn();
    return c;
  };
  return { deps, server, client };
}

/** A request with exactly the headers given: no cookie jar, no default Origin. */
function raw(
  server: { url: URL },
  method: string,
  path: string,
  { headers, body }: { headers?: Record<string, string>; body?: RequestInit["body"] } = {},
) {
  return fetch(new URL(`/api/v1${path}`, server.url), { method, headers, body });
}

const appJson = (body: unknown) => ({
  body: JSON.stringify(body),
  headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
});

const json = (body: unknown) => ({
  body: JSON.stringify(body),
  headers: { "content-type": "application/json" },
});

// ---------------------------------------------------------------------------------------------------
// IDOR: every resource, every verb, with a second user holding a valid session.
// ---------------------------------------------------------------------------------------------------
describe.each(dbBackends)("IDOR (%s)", (_name, backend) => {
  async function world() {
    const { deps, server, client } = await boot(await backend());
    const ann = await client("ann@example.com");
    const bob = await client("bob@example.com");
    const image = await ann.uploadMeta(await encodePng(pixels(256, 256)));
    const annKey = ((await (await ann.postJson("/keys", {})).json()) as { key: string }).key;
    const encode = OperationAccepted.parse(
      await (
        await ann.postJson("/operations/encode", {
          imageId: image.id,
          layers: [{ method: lsb, message: SECRET }],
        })
      ).json(),
    );
    const decode = OperationAccepted.parse(
      await (
        await ann.postJson("/operations/decode", { imageId: image.id, method: "auto" })
      ).json(),
    );
    const experiment = OperationAccepted.parse(
      await (
        await ann.postJson("/experiments", { mode: "A", imageId: image.id, message: SECRET })
      ).json(),
    );
    return { deps, server, ann, bob, image, annKey, encode, decode, experiment };
  }

  test("another user's image, operation, experiment and key are 404 or key_invalid, never 200", async () => {
    const { ann, bob, image, annKey, encode, decode, experiment } = await world();
    const notFound: [string, string][] = [
      ["GET", `/images/${image.id}`],
      ["DELETE", `/images/${image.id}`],
      ["GET", `/operations/${encode.id}`],
      ["GET", `/operations/${decode.id}`],
      ["DELETE", `/operations/${encode.id}`],
      ["GET", `/experiments/${experiment.id}`],
      // An experiment is an operation too, so the operation routes must not leak it either.
      ["GET", `/operations/${experiment.id}`],
      ["DELETE", `/operations/${experiment.id}`],
      // A recipe opens the image it was made for, so only its owner may ask for one.
      ["GET", `/images/${image.id}/recipe`],
    ];
    for (const [method, path] of notFound) {
      const res = await bob.request(method, path);
      expect([method, path, res.status]).toEqual([method, path, 404]);
      expect(await res.text()).not.toContain(SECRET);
    }

    // Using someone else's image as a source: the same 404 as for an image that does not exist.
    const sources: [string, object][] = [
      ["/operations/encode", { imageId: image.id, layers: [{ method: lsb, message: "x" }] }],
      ["/operations/decode", { imageId: image.id, method: "auto" }],
      ["/experiments", { mode: "A", imageId: image.id, message: "x" }],
    ];
    for (const [path, body] of sources) {
      const res = await bob.postJson(path, body);
      expect([path, res.status]).toEqual([path, 404]);
      expect(await errorCode(res)).toBe("image_not_found");
    }

    // Someone else's key is not bob's to verify, hide or reveal with: sharing goes through a recipe (ADR 13).
    const verify = await bob.postJson("/keys/verify", { key: annKey });
    expect(verify.status).toBe(400);
    expect(await errorCode(verify)).toBe("key_invalid");
    const hide = await bob.postJson("/operations/encode", {
      imageId: image.id,
      layers: [{ method: lsb, message: "x" }],
      key: annKey,
    });
    expect(hide.status).toBe(400);
    expect(await errorCode(hide)).toBe("key_invalid");
    const keyed = await bob.postJson("/operations/decode", {
      imageId: image.id,
      method: "auto",
      key: annKey,
    });
    expect(keyed.status).toBe(400);
    expect(await errorCode(keyed)).toBe("key_invalid");

    // Lists show only the caller's own things.
    for (const path of ["/images", "/operations"]) {
      const res = await bob.request("GET", path);
      expect(await res.text()).not.toContain(image.id);
    }
    expect((await bob.request("GET", "/keys/active")).status).toBe(404);

    // Nothing of ann's was touched by bob's attempts.
    expect((await ann.request("GET", `/images/${image.id}`)).status).toBe(200);
    expect((await ann.request("GET", `/operations/${encode.id}`)).status).toBe(200);
    expect((await ann.request("GET", `/experiments/${experiment.id}`)).status).toBe(200);
    expect((await ann.request("GET", "/keys/active")).status).toBe(200);
  });

  test("a finished operation served from the cache is still 404 for another user", async () => {
    const { deps, ann, bob, encode } = await world();
    const repo = deps.operations as MemoryOperationRepository;
    if (!("patch" in repo)) return; // Postgres rows are finished by the worker; the memory fake stands in.
    repo.patch(encode.id, { status: "succeeded" });
    expect((await ann.request("GET", `/operations/${encode.id}`)).status).toBe(200); // fills the cache
    for (let i = 0; i < 2; i++) {
      expect((await bob.request("GET", `/operations/${encode.id}`)).status).toBe(404);
    }
  });

  test("a revealed message is handed to its owner only, even when the id leaks", async () => {
    const { deps, ann, bob, decode } = await world();
    const repo = deps.operations as MemoryOperationRepository;
    await createTestMessageHandoff(deps.kv).putRevealed(decode.id, { lsb: SECRET });
    if ("patch" in repo) repo.patch(decode.id, { status: "succeeded" });
    expect((await bob.request("GET", `/operations/${decode.id}`)).status).toBe(404);
    expect((await ann.request("GET", `/operations/${decode.id}`)).status).toBe(200);
    expect(await (await bob.request("GET", `/operations/${decode.id}`)).text()).not.toContain(
      SECRET,
    );
  });

  test("ids that are not ids never reach the database", async () => {
    const { ann } = await world();
    const hostile = [
      "nope",
      "1' OR '1'='1",
      "..%2Fusers",
      "%00",
      "00000000-0000-0000-0000-000000000000",
    ];
    for (const id of hostile) {
      for (const path of [`/images/${id}`, `/operations/${id}`, `/experiments/${id}`]) {
        const res = await ann.request("GET", path);
        expect([path, res.status]).toEqual([path, 404]);
      }
    }
  });

  test("a forged list cursor cannot read another user's rows", async () => {
    const { ann, bob, image } = await world();
    // A cursor is opaque base64url JSON of (createdAt, id); aim it at the far future so a leak would show.
    const forged = Buffer.from(
      JSON.stringify({ createdAt: "2999-01-01T00:00:00.000Z", id: image.id }),
    ).toString("base64url");
    for (const path of ["/images", "/operations"]) {
      const res = await bob.request("GET", `${path}?cursor=${forged}`);
      expect(await res.text()).not.toContain(image.id);
    }
    const own = await ann.request("GET", `/images?cursor=${forged}`);
    expect([200, 400]).toContain(own.status);
  });

  test("every protected route answers 401 without a session", async () => {
    const { server, image, encode } = await world();
    const routes: [string, string][] = [
      ["GET", "/auth/me"],
      ["GET", "/images"],
      ["POST", "/images"],
      ["GET", `/images/${image.id}`],
      ["DELETE", `/images/${image.id}`],
      ["GET", "/operations"],
      ["POST", "/operations/encode"],
      ["POST", "/operations/decode"],
      ["GET", `/operations/${encode.id}`],
      ["DELETE", `/operations/${encode.id}`],
      ["POST", "/experiments"],
      ["GET", `/experiments/${encode.id}`],
      ["POST", "/keys"],
      ["POST", "/keys/rotate"],
      ["POST", "/keys/verify"],
      ["GET", "/keys/active"],
      ["DELETE", "/keys/active"],
    ];
    for (const [method, path] of routes) {
      const res = await raw(server, method, path, { headers: { origin: TEST_ORIGIN } });
      expect([method, path, res.status]).toEqual([method, path, 401]);
    }
  });
});

// ---------------------------------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------------------------------
describe("upload abuse", () => {
  const PNG_SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

  function chunk(type: string, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, Bun.hash.crc32(out.subarray(4, 8 + data.length)));
    return out;
  }

  /** A PNG whose header claims `width` x `height` while the data holds one pixel row: a lying bomb. */
  async function lyingPng(width: number, height: number) {
    const ihdr = new Uint8Array(13);
    const view = new DataView(ihdr.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    ihdr.set([8, 6], 8);
    const idat = new Uint8Array(await Bun.deflateSync(Buffer.alloc(1 + Math.min(width, 1000) * 4)));
    return Buffer.concat([
      PNG_SIGNATURE,
      chunk("IHDR", ihdr),
      chunk("IDAT", idat),
      chunk("IEND", new Uint8Array()),
    ]);
  }

  /** A genuine, highly compressed PNG of `side` x `side` zero pixels: valid, under the byte limits, over the pixel cap. */
  async function hugePng(side: number) {
    const ihdr = new Uint8Array(13);
    const view = new DataView(ihdr.buffer);
    view.setUint32(0, side);
    view.setUint32(4, side);
    ihdr.set([8, 6], 8);
    // Deflate one row at a time: a single 256 MiB buffer is not needed.
    const row = Buffer.alloc(1 + side * 4);
    const deflate = zlib.createDeflate({ level: 9 });
    const parts: Buffer[] = [];
    deflate.on("data", (part: Buffer) => parts.push(part));
    for (let y = 0; y < side; y++) deflate.write(row);
    await new Promise((resolve) => deflate.end(resolve));
    return Buffer.concat([
      PNG_SIGNATURE,
      chunk("IHDR", ihdr),
      chunk("IDAT", new Uint8Array(Buffer.concat(parts))),
      chunk("IEND", new Uint8Array()),
    ]);
  }

  /** A real JPEG with its start-of-frame dimensions rewritten to 16000 x 16000 (256 million pixels). */
  async function lyingJpeg() {
    const bytes = Buffer.from(await new Bun.Image(await encodePng(pixels(16, 16))).jpeg().bytes());
    for (let i = 0; i < bytes.length - 9; i++) {
      if (bytes[i] === 0xff && (bytes[i + 1] === 0xc0 || bytes[i + 1] === 0xc2)) {
        bytes.writeUInt16BE(16000, i + 5);
        bytes.writeUInt16BE(16000, i + 7);
        return bytes;
      }
    }
    throw new Error("no SOF marker");
  }

  /** A real WebP with its frame dimensions rewritten to 16383 x 16383 (268 million pixels). */
  async function lyingWebp() {
    const bytes = Buffer.from(await new Bun.Image(await encodePng(pixels(16, 16))).webp().bytes());
    const at = bytes.indexOf("VP8");
    const fourcc = bytes.subarray(at, at + 4).toString("latin1");
    const data = at + 8;
    if (fourcc === "VP8L") {
      const head = bytes.readUInt32LE(data + 1);
      bytes.writeUInt32LE(((head & 0xf0000000) | 0x0fffffff) >>> 0, data + 1);
    } else if (fourcc === "VP8 ") {
      bytes.writeUInt16LE(0x3fff, data + 6);
      bytes.writeUInt16LE(0x3fff, data + 8);
    } else {
      throw new Error(`unexpected WebP chunk ${fourcc}`);
    }
    return bytes;
  }

  async function upload() {
    const storage = createMemoryObjectStore();
    const { deps, server, client } = await boot({ storage });
    return { deps, server, storage, ann: await client("ann@example.com") };
  }

  test.each([
    ["HTML", () => "<html><script>alert(document.cookie)</script></html>"],
    ["SVG with a script", () => '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'],
    ["a PDF", () => "%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF"],
    ["a ZIP", () => new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0])],
    ["an ELF binary", () => new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0])],
    ["a shell script", () => "#!/bin/sh\nrm -rf /\n"],
    ["a GIF", () => new Uint8Array([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 0, 0, 0, 59])],
  ])("refuses %s even when it is named photo.png and typed image/png", async (_what, bytes) => {
    const { ann } = await upload();
    const res = await ann.upload(bytes());
    expect(res.status).toBe(415);
    expect(await errorCode(res)).toBe("unsupported_image");
  });

  test("a PNG with a script or PHP tail is re-encoded, so the tail is never stored", async () => {
    const { deps, storage, ann } = await upload();
    const tail = "<?php system($_GET['c']); ?><script>alert(1)</script>";
    const png = Buffer.concat([await encodePng(pixels(16, 16)), Buffer.from(tail)]);
    const meta = await ann.uploadMeta(png);
    const row = await deps.images.findOwned(ann.userId, meta.id);
    const stored = await storage.get((row as { storage_key: string }).storage_key);
    expect(stored).toBeTruthy();
    expect(Buffer.from(stored as Uint8Array).includes("<?php")).toBe(false);
    expect(Buffer.from(stored as Uint8Array).includes("<script>")).toBe(false);
  });

  test.each([
    ["PNG header claiming 2^31 x 2^31", () => lyingPng(0x7fffffff, 0x7fffffff)],
    ["PNG header claiming 60000 x 60000", () => lyingPng(60000, 60000)],
    ["JPEG frame claiming 16000 x 16000", lyingJpeg],
    ["a valid, highly compressed 8192 x 8192 PNG", () => hugePng(8192)],
    ["WebP frame claiming 16383 x 16383", lyingWebp],
  ])("refuses a decompression bomb: %s", async (_what, make) => {
    const { server, ann } = await upload();
    const bomb = await make();
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    const started = performance.now();
    const res = await ann.upload(bomb);
    // The size control rejects it, not the decoder's format check.
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("invalid_image");
    // Refused from the header, not after allocating gigabytes.
    expect(performance.now() - started).toBeLessThan(3_000);
    // And the API still serves everyone afterwards.
    expect((await raw(server, "GET", "/health")).status).toBeLessThan(600);
    expect((await ann.request("GET", "/images")).status).toBe(200);
  });

  test("refuses a file over 10 MiB, a body far over it and a lying Content-Length", async () => {
    const { server, ann } = await upload();
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    expect((await ann.upload(big)).status).toBe(413);

    const huge = new FormData();
    huge.set("file", new File([new Uint8Array(40 * 1024 * 1024)], "a.png"));
    expect((await ann.request("POST", "/images", { body: huge })).status).toBe(413);

    // A declared length over the cap is refused before the body is read.
    const cookie = [...ann.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const declared = await raw(server, "POST", "/images", {
      headers: {
        origin: TEST_ORIGIN,
        cookie,
        "content-type": "multipart/form-data; boundary=x",
        "content-length": String(50 * 1024 * 1024),
      },
      body: "--x--",
    }).catch(() => null);
    expect(declared === null || [400, 413].includes(declared.status)).toBe(true);
  });

  test("refuses other content types and malformed multipart bodies", async () => {
    const { server, ann } = await upload();
    const cookie = [...ann.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const headers = { origin: TEST_ORIGIN, cookie };
    const png = await encodePng(pixels(8, 8));
    expect(
      (
        await raw(server, "POST", "/images", {
          headers: { ...headers, "content-type": "image/png" },
          body: png as Uint8Array<ArrayBuffer>,
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await raw(server, "POST", "/images", {
          headers: { ...headers, "content-type": "multipart/form-data; boundary=x" },
          body: '--x\r\ncontent-disposition: form-data; name="file"; filename="a.png"\r\n\r\ntruncated',
        })
      ).status,
    ).toBe(400);
    const wrongField = new FormData();
    wrongField.set("photo", new File([png as Uint8Array<ArrayBuffer>], "a.png"));
    expect((await ann.request("POST", "/images", { body: wrongField })).status).toBe(400);
  });

  test("a hostile file name never reaches a storage key", async () => {
    const { deps, ann } = await upload();
    const res = await ann.upload(await encodePng(pixels(8, 8)), {
      name: "../../../etc/passwd\0.png",
      type: "image/png",
    });
    expect(res.status).toBe(201);
    const meta = (await res.json()) as { id: string };
    const row = (await deps.images.findOwned(ann.userId, meta.id)) as { storage_key: string };
    expect(row.storage_key).toMatch(new RegExp(`^users/${ann.userId}/[0-9a-f-]{36}\\.png$`));
  });
});

// ---------------------------------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------------------------------
describe("token tampering", () => {
  const b64 = (value: string | Uint8Array) => Buffer.from(value).toString("base64url");
  const text = (part: string) => Buffer.from(part, "base64url").toString("utf8");

  async function victim() {
    const { server, client } = await boot();
    const ann = await client("ann@example.com");
    const token = ann.cookies.get(ACCESS_COOKIE) as string;
    const [header, payload, signature] = token.split(".") as [string, string, string];
    const claims = JSON.parse(text(payload)) as {
      sub: string;
      jti: string;
      iat: number;
      exp: number;
    };
    const me = (accessToken: string | undefined) =>
      raw(server, "GET", "/auth/me", {
        headers: accessToken === undefined ? {} : { cookie: `${ACCESS_COOKIE}=${accessToken}` },
      });
    return { server, client, ann, token, header, payload, signature, claims, me };
  }

  test("the genuine token works, so the failures below are caused by the tampering", async () => {
    const { token, me } = await victim();
    expect((await me(token)).status).toBe(200);
  });

  test("a changed payload, header, signature or length is refused", async () => {
    const { client, header, payload, signature, claims, me } = await victim();
    const bob = await client("bob@example.com");
    const bobId = bob.userId;
    const swap = (changes: object) => b64(JSON.stringify({ ...claims, ...changes }));
    const flip = (s: string) => (s.startsWith("A") ? `B${s.slice(1)}` : `A${s.slice(1)}`);
    const tokens = [
      `${header}.${swap({ sub: bobId })}.${signature}`, // another user, old signature
      `${header}.${swap({ exp: claims.exp + 86_400 })}.${signature}`, // longer life
      `${header}.${payload}.${flip(signature)}`,
      `${header}.${payload}.${signature.slice(0, -2)}`,
      `${header}.${payload}.${signature}A`,
      `${header}.${payload}.`,
      `${header}.${payload}`,
      `${header}.${payload}.${signature}.extra`,
      `${flip(header)}.${payload}.${signature}`,
      "",
      "not.a.jwt",
      "....",
      "Bearer x",
    ];
    for (const token of tokens) {
      expect([token.slice(0, 30), (await me(token)).status]).toEqual([token.slice(0, 30), 401]);
    }
  });

  /** A token carrying a valid signature made with the real HKDF-derived key, so only its content can fail. */
  const signed = (header: string, payload: string) => {
    const key = new Uint8Array(hkdfSync("sha256", TEST_JWT_SECRET, "", "access-token", 32));
    const input = `${header}.${payload}`;
    return `${input}.${b64(new Bun.CryptoHasher("sha256", key).update(input).digest() as Buffer)}`;
  };

  test("a correctly signed token is accepted, so the signed forgeries below fail on their content", async () => {
    const { header, payload, me } = await victim();
    expect((await me(signed(header, payload))).status).toBe(200);
  });

  test("alg none, other algorithms and a missing signature are refused", async () => {
    const { payload, claims, me } = await victim();
    // Signed with the real key: only the header is wrong.
    for (const alg of ["HS512", "none"]) {
      const header = b64(JSON.stringify({ alg, typ: "JWT" }));
      expect((await me(signed(header, payload))).status).toBe(401);
    }
    for (const alg of ["none", "None", "NONE", "HS512", "RS256", "ES256"]) {
      const header = b64(JSON.stringify({ alg, typ: "JWT" }));
      expect((await me(`${header}.${payload}.`)).status).toBe(401);
      expect((await me(`${header}.${payload}`)).status).toBe(401);
    }
    const sub = b64(JSON.stringify({ ...claims, sub: crypto.randomUUID() }));
    expect((await me(`${b64(JSON.stringify({ alg: "none" }))}.${sub}.`)).status).toBe(401);
  });

  test("a token signed with another secret, or with the raw secret instead of the derived key, is refused", async () => {
    const { claims, me } = await victim();
    const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const payload = b64(JSON.stringify(claims));
    const other = createAccessTokens({
      secret: "another-secret-that-is-long-enough!!",
      ttlSeconds: 900,
    });
    expect((await me(other.sign(claims.sub).token)).status).toBe(401);
    // Key confusion: the HMAC key is HKDF-derived, so a signature made with JWT_SECRET itself is worthless.
    const mac = new Bun.CryptoHasher("sha256", TEST_JWT_SECRET)
      .update(`${header}.${payload}`)
      .digest() as Buffer;
    expect((await me(`${header}.${payload}.${b64(mac)}`)).status).toBe(401);
  });

  test("an expired token and validly signed claims of the wrong type are refused", async () => {
    const { header, claims, me } = await victim();
    const at = (ms: number) =>
      createAccessTokens({ secret: TEST_JWT_SECRET, ttlSeconds: 900, now: () => ms });
    expect((await me(at(Date.now() - 16 * 60_000).sign(claims.sub).token)).status).toBe(401);
    // A token issued in the future is no problem by itself: only exp counts.
    expect((await me(at(Date.now() + 60_000).sign(claims.sub).token)).status).toBe(200);
    const forged = (changes: object) =>
      signed(header, b64(JSON.stringify({ ...claims, ...changes })));
    expect((await me(forged({}))).status).toBe(200);
    expect((await me(forged({ sub: 1 }))).status).toBe(401);
    expect((await me(forged({ jti: 2 }))).status).toBe(401);
    expect((await me(forged({ exp: claims.exp + 0.5 }))).status).toBe(401);
    expect((await me(forged({ iat: "x" }))).status).toBe(401);
    expect((await me(forged({ exp: "y" }))).status).toBe(401);
    expect((await me(forged({ exp: Math.floor(Date.now() / 1000) - 1 }))).status).toBe(401);
    expect((await me(signed(header, b64("null")))).status).toBe(401);
    expect((await me(signed(header, b64("{")))).status).toBe(401);
  });

  test("a validly signed token for a user that does not exist is refused", async () => {
    const { me } = await victim();
    const tokens = createAccessTokens({ secret: TEST_JWT_SECRET, ttlSeconds: 900 });
    expect((await me(tokens.sign(crypto.randomUUID()).token)).status).toBe(401);
  });

  test("a refresh token is no access token and an access token is no refresh token", async () => {
    const { server, ann, token } = await victim();
    const refresh = ann.cookies.get(REFRESH_COOKIE) as string;
    const asAccess = await raw(server, "GET", "/auth/me", {
      headers: { cookie: `${ACCESS_COOKIE}=${refresh}` },
    });
    expect(asAccess.status).toBe(401);
    const asRefresh = await raw(server, "POST", "/auth/refresh", {
      headers: { origin: TEST_ORIGIN, cookie: `${REFRESH_COOKIE}=${token}` },
    });
    expect(asRefresh.status).toBe(401);
  });

  test("garbage, truncated and altered refresh tokens are refused and clear the cookies", async () => {
    const { server, ann } = await victim();
    const refresh = ann.cookies.get(REFRESH_COOKIE) as string;
    for (const bad of [
      "",
      "x",
      refresh.slice(1),
      `${refresh}A`,
      refresh.toUpperCase(),
      "A".repeat(43),
    ]) {
      const res = await raw(server, "POST", "/auth/refresh", {
        headers: { origin: TEST_ORIGIN, cookie: `${REFRESH_COOKIE}=${bad}` },
      });
      expect(res.status).toBe(401);
    }
    // The real token survived the attempts.
    const ok = await raw(server, "POST", "/auth/refresh", {
      headers: { origin: TEST_ORIGIN, cookie: `${REFRESH_COOKIE}=${refresh}` },
    });
    expect(ok.status).toBe(200);
  });

  test("session cookies are httpOnly, SameSite=Lax and scoped to the API", async () => {
    const { server } = await boot();
    await raw(
      server,
      "POST",
      "/auth/register",
      appJson({ email: "a@example.com", password: "correct horse battery" }),
    );
    const res = await raw(server, "POST", "/auth/login", {
      ...appJson({ email: "a@example.com", password: "correct horse battery" }),
      headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
    });
    const cookies = res.headers.getSetCookie().map((c) => new Bun.Cookie(c));
    expect(cookies.map((c) => c.name).sort()).toEqual([ACCESS_COOKIE, REFRESH_COOKIE]);
    for (const cookie of cookies) {
      expect(cookie.httpOnly).toBe(true);
      expect(cookie.sameSite).toBe("lax");
    }
    expect(cookies.find((c) => c.name === ACCESS_COOKIE)?.path).toBe("/api/v1");
    expect(cookies.find((c) => c.name === REFRESH_COOKIE)?.path).toBe("/api/v1/auth");
    // Tokens are never in the body.
    expect(await res.text()).not.toMatch(/eyJ|token/i);
  });

  test("internal errors do not leak details to the client", async () => {
    const failing = testServerDeps();
    failing.users = {
      ...failing.users,
      findByEmail: async () => {
        throw new Error("connection to db-internal.example:5432 refused, password=hunter2");
      },
    };
    const server = createServer(failing);
    servers.push(server);
    const originalError = console.error;
    console.error = () => {};
    try {
      const res = await raw(server, "POST", "/auth/login", {
        ...appJson({ email: "a@example.com", password: "whatever1" }),
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
      });
      expect(res.status).toBe(500);
      const body = await res.text();
      expect(body).not.toContain("hunter2");
      expect(body).not.toContain("db-internal");
      expect(await ApiError.parseAsync(JSON.parse(body))).toMatchObject({
        error: { code: "internal" },
      });
    } finally {
      console.error = originalError;
    }
  });
});

// ---------------------------------------------------------------------------------------------------
// CSRF
// ---------------------------------------------------------------------------------------------------
describe("CSRF", () => {
  // Every state-changing route of the API, with a body that would succeed if the Origin were not checked.
  async function setup() {
    const { deps, server, client } = await boot();
    const ann = await client("ann@example.com");
    const image = await ann.uploadMeta(await encodePng(pixels(32, 32)));
    const key = ((await (await ann.postJson("/keys", {})).json()) as { key: string }).key;
    const form = () => {
      const f = new FormData();
      f.set("file", new File([new Uint8Array([1])], "a.png"));
      return f;
    };
    const routes: [string, string, () => RequestInit][] = [
      [
        "POST",
        "/auth/register",
        () => json({ email: "evil@example.com", password: "correct horse battery" }),
      ],
      [
        "POST",
        "/auth/login",
        () => json({ email: "ann@example.com", password: "correct horse battery" }),
      ],
      ["POST", "/auth/refresh", () => ({})],
      ["POST", "/auth/logout", () => ({})],
      ["POST", "/images", () => ({ body: form() })],
      ["DELETE", `/images/${image.id}`, () => ({})],
      [
        "POST",
        "/operations/encode",
        () => json({ imageId: image.id, layers: [{ method: lsb, message: "x" }] }),
      ],
      ["POST", "/operations/decode", () => json({ imageId: image.id, method: "auto" })],
      ["DELETE", `/operations/${crypto.randomUUID()}`, () => ({})],
      ["POST", "/experiments", () => json({ mode: "A", imageId: image.id, message: "x" })],
      ["POST", "/keys", () => ({})],
      ["POST", "/keys/rotate", () => ({})],
      ["POST", "/keys/verify", () => json({ key })],
      ["DELETE", "/keys/active", () => ({})],
    ];
    const cookie = [...ann.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    return { deps, server, ann, image, routes, cookie };
  }

  const badOrigins: [string, Record<string, string>][] = [
    ["none", {}],
    ["null", { origin: "null" }],
    ["another site", { origin: "https://evil.example" }],
    ["a sibling subdomain", { origin: "http://sub.localhost:3000" }],
    ["the same host on another port", { origin: "http://localhost:3001" }],
    ["the same host on https", { origin: "https://localhost:3000" }],
    ["a prefix of the allowed origin", { origin: `${TEST_ORIGIN}.evil.example` }],
    ["a trailing slash", { origin: `${TEST_ORIGIN}/` }],
    ["a different case", { origin: TEST_ORIGIN.toUpperCase() }],
    ["only a matching Referer", { referer: `${TEST_ORIGIN}/page` }],
    ["only Sec-Fetch-Site: same-origin", { "sec-fetch-site": "same-origin" }],
  ];

  test("every state-changing route needs the app's Origin, and a refused request has no effect", async () => {
    const { deps, server, ann, image, routes, cookie } = await setup();
    for (const [method, path, init] of routes) {
      for (const [label, headers] of badOrigins) {
        const { headers: extra, ...rest } = init() as { headers?: Record<string, string> };
        const res = await raw(server, method, path, {
          ...rest,
          headers: { ...extra, ...headers, cookie },
        });
        expect([method, path, label, res.status]).toEqual([method, path, label, 403]);
        expect(await errorCode(res)).toBe("forbidden_origin");
      }
    }
    // Nothing happened: the session, the image and the key are all intact, and nothing was queued.
    expect((await ann.request("GET", "/auth/me")).status).toBe(200);
    expect((await ann.request("GET", `/images/${image.id}`)).status).toBe(200);
    expect((await ann.request("GET", "/keys/active")).status).toBe(200);
    const operations = (await (await ann.request("GET", "/operations")).json()) as {
      operations: unknown[];
    };
    expect(operations.operations).toEqual([]);
    expect(await deps.users.findByEmail("evil@example.com")).toBeNull();
  });

  test("methods the API does not define are not served, with or without an Origin", async () => {
    const { server, image, cookie } = await setup();
    for (const method of ["PUT", "PATCH"]) {
      for (const origin of [TEST_ORIGIN, "https://evil.example"]) {
        const res = await raw(server, method, `/images/${image.id}`, {
          headers: { cookie, origin },
        });
        expect([
          method,
          origin,
          res.status === 403 || res.status === 404 || res.status === 405,
        ]).toEqual([method, origin, true]);
      }
    }
  });

  test("a form post from another site (the classic CSRF) is refused whatever its content type", async () => {
    const { server, image, cookie } = await setup();
    for (const type of [
      "application/x-www-form-urlencoded",
      "text/plain",
      "multipart/form-data; boundary=x",
    ]) {
      const res = await raw(server, "POST", "/operations/decode", {
        headers: { cookie, origin: "https://evil.example", "content-type": type },
        body: JSON.stringify({ imageId: image.id, method: "auto" }),
      });
      expect(res.status).toBe(403);
    }
  });

  test("reads and the allowed Origin go through", async () => {
    const { server, cookie } = await setup();
    expect((await raw(server, "GET", "/auth/me", { headers: { cookie } })).status).toBe(200);
    expect((await raw(server, "GET", "/images", { headers: { cookie } })).status).toBe(200);
    expect(
      (await raw(server, "POST", "/keys/verify", { headers: { cookie, origin: TEST_ORIGIN } }))
        .status,
    ).not.toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------------
// Rate limits: each limited route is hit past its limit with the real constants.
// ---------------------------------------------------------------------------------------------------
describe("rate limits trigger", () => {
  test("register: the sixth request in an hour from one IP", async () => {
    const { server } = await boot();
    const { limit } = AUTH_RATE_LIMITS.registerIp;
    const register = (i: number) =>
      raw(server, "POST", "/auth/register", {
        ...appJson({ email: `u${i}@example.com`, password: "correct horse battery" }),
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
      });
    for (let i = 0; i < limit; i++) expect((await register(i)).status).toBe(202);
    const limited = await register(limit);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await errorCode(limited)).toBe("rate_limited");
  }, 30_000);

  test("login: the 21st attempt from one IP, and the 11th failure for one e-mail", async () => {
    const { server } = await boot();
    const login = (email: string, password = "wrong password") =>
      raw(server, "POST", "/auth/login", {
        ...appJson({ email, password }),
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
      });
    // Failures for one e-mail and IP: 10 are answered, the 11th is a 429 (a correct password included).
    for (let i = 0; i < AUTH_RATE_LIMITS.loginFailures.limit; i++) {
      expect((await login("target@example.com")).status).toBe(401);
    }
    const blocked = await login("target@example.com");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);

    // Attempts per IP: the budget is 20 in all, 10 already used above (the 11th was refused first).
    const remaining = AUTH_RATE_LIMITS.loginIp.limit - AUTH_RATE_LIMITS.loginFailures.limit - 1;
    for (let i = 0; i < remaining; i++)
      expect((await login(`other${i}@example.com`)).status).toBe(401);
    const ipLimited = await login("last@example.com");
    expect(ipLimited.status).toBe(429);
  }, 60_000);

  test("refresh: the 61st request in 15 minutes from one IP", async () => {
    const { server } = await boot();
    const refresh = () =>
      raw(server, "POST", "/auth/refresh", { headers: { origin: TEST_ORIGIN } });
    for (let i = 0; i < AUTH_RATE_LIMITS.refreshIp.limit; i++)
      expect((await refresh()).status).toBe(401);
    const limited = await refresh();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  }, 30_000);

  test("upload: the 61st upload in an hour for one user, while another user is unaffected", async () => {
    const { client } = await boot();
    const ann = await client("ann@example.com");
    const bob = await client("bob@example.com");
    const png = await encodePng(pixels(8, 8));
    for (let i = 0; i < IMAGE_RATE_LIMITS.upload.limit; i++) {
      expect((await ann.upload(png)).status).toBe(201);
    }
    const limited = await ann.upload(png);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await bob.upload(png)).status).toBe(201);
  }, 60_000);

  test.each([
    ["encode", "/operations/encode", OPERATION_RATE_LIMITS.create.limit],
    ["decode", "/operations/decode", OPERATION_RATE_LIMITS.create.limit],
    ["experiment", "/experiments", EXPERIMENT_RATE_LIMITS.create.limit],
  ])(
    "job creation (%s): the request past the hourly limit, charged even when invalid",
    async (_n, path, limit) => {
      const { client } = await boot();
      const ann = await client("ann@example.com");
      const bob = await client("bob@example.com");
      for (let i = 0; i < limit; i++) {
        expect((await ann.postJson(path, {})).status).toBe(400);
      }
      const limited = await ann.postJson(path, {});
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await bob.postJson(path, {})).status).toBe(400);
    },
    60_000,
  );

  test("keys: verify and change are limited per user", async () => {
    const { client } = await boot();
    const ann = await client("ann@example.com");
    for (let i = 0; i < KEY_RATE_LIMITS.verify.limit; i++) {
      expect((await ann.postJson("/keys/verify", { key: "sk_short" })).status).toBe(400);
    }
    expect((await ann.postJson("/keys/verify", { key: "sk_short" })).status).toBe(429);
    for (let i = 0; i < KEY_RATE_LIMITS.change.limit; i++) {
      expect((await ann.request("DELETE", "/keys/active")).status).toBe(404);
    }
    expect((await ann.request("DELETE", "/keys/active")).status).toBe(429);
  }, 30_000);

  test("the limiter counts the client IP a trusted proxy reports, not a header anyone can send", async () => {
    const { server } = await boot({ trustedProxies: loopback });
    const refresh = (headers: Record<string, string>) =>
      raw(server, "POST", "/auth/refresh", { headers: { origin: TEST_ORIGIN, ...headers } });
    for (let i = 0; i < AUTH_RATE_LIMITS.refreshIp.limit; i++) {
      await refresh({ "x-client-ip": "203.0.113.9" });
    }
    expect((await refresh({ "x-client-ip": "203.0.113.9" })).status).toBe(429);
    // Another client IP has its own budget, and X-Forwarded-For is not believed.
    expect((await refresh({ "x-client-ip": "203.0.113.10" })).status).toBe(401);
    expect(
      (await refresh({ "x-client-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1" })).status,
    ).toBe(429);
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------------
// Logout, the denylist and what lives in Redis
// ---------------------------------------------------------------------------------------------------
describe.each(kvNamed)("login throttle per account (%s)", (_name, { make }) => {
  const limit = AUTH_RATE_LIMITS.loginAccount.limit;
  const PASSWORD = "correct horse battery";
  const attempt = (
    server: { url: URL },
    ip: string,
    password: string,
    email = "victim@example.com",
  ) =>
    raw(server, "POST", "/auth/login", {
      ...appJson({ email, password }),
      headers: { origin: TEST_ORIGIN, "content-type": "application/json", "x-client-ip": ip },
    });
  const start = async () => {
    const { kv } = make();
    const recorder = recordingStore(kv);
    const booted = await boot({
      kv: recorder.store,
      trustedProxies: new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]),
    });
    await booted.client("victim@example.com");
    // Registering logged in once, which took a slot; the tests start from an empty counter.
    const digest = new Bun.CryptoHasher("sha256").update("victim@example.com").digest("hex");
    await kv.del(`ratelimit:${AUTH_RATE_LIMITS.loginAccount.name}:${digest}`);
    return { ...booted, kv, recorder };
  };

  test("a parallel burst from many IPs gets no more guesses than the limit", async () => {
    const { server } = await start();
    const burst = limit * 4;
    const statuses = await Promise.all(
      Array.from({ length: burst }, (_, i) =>
        attempt(server, `198.51.100.${i + 1}`, "wrong password"),
      ),
    ).then((responses) => responses.map((res) => res.status));
    expect(statuses.filter((s) => s === 401)).toHaveLength(limit);
    expect(statuses.filter((s) => s === 429)).toHaveLength(burst - limit);
  }, 60_000);

  test("the lockout is an expiring counter, and a lifted lock lets the owner in", async () => {
    const { server, kv } = await start();
    const key = new Bun.CryptoHasher("sha256").update("victim@example.com").digest("hex");
    await Promise.all(
      Array.from({ length: limit }, (_, i) =>
        attempt(server, `198.51.100.${i + 1}`, "wrong password"),
      ),
    );
    // Locked: even the right password is refused, from an IP never seen before.
    expect((await attempt(server, "203.0.113.1", PASSWORD)).status).toBe(429);
    // The counter has a TTL, so the lock cannot outlive the window.
    const counter = await kv.increment(`ratelimit:${AUTH_RATE_LIMITS.loginAccount.name}:${key}`, 1);
    expect(counter.ttlMs).toBeLessThanOrEqual(AUTH_RATE_LIMITS.loginAccount.windowMs);

    await kv.del(`ratelimit:${AUTH_RATE_LIMITS.loginAccount.name}:${key}`);
    expect((await attempt(server, "203.0.113.2", PASSWORD)).status).toBe(200);
  }, 60_000);

  const lock = (server: { url: URL }, email = "victim@example.com") =>
    Promise.all(
      Array.from({ length: limit }, (_, i) =>
        attempt(server, `198.51.100.${i + 1}`, "wrong password", email),
      ),
    );

  test("a locked account refuses an unknown IP with the same 429 whether or not it exists", async () => {
    const { server } = await start();
    await lock(server);
    await lock(server, "nobody@example.com");
    const real = await attempt(server, "203.0.113.1", PASSWORD);
    const ghost = await attempt(server, "203.0.113.1", PASSWORD, "nobody@example.com");
    expect([real.status, ghost.status]).toEqual([429, 429]);
    expect(await real.text()).toBe(await ghost.text());
    expect(real.headers.get("content-type")).toBe(ghost.headers.get("content-type"));
    const windowSeconds = AUTH_RATE_LIMITS.loginAccount.windowMs / 1000;
    for (const res of [real, ghost]) {
      const retryAfter = Number(res.headers.get("retry-after"));
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(windowSeconds);
    }
  }, 60_000);

  test("a known client gets in while the account is locked; an unknown IP does not", async () => {
    const { server } = await start();
    expect((await attempt(server, "192.0.2.10", PASSWORD)).status).toBe(200);
    await lock(server);
    expect((await attempt(server, "203.0.113.1", PASSWORD)).status).toBe(429);
    expect((await attempt(server, "192.0.2.10", PASSWORD)).status).toBe(200);
    // The exemption is for the account lock only: wrong guesses from it are still just 401s.
    expect((await attempt(server, "192.0.2.10", "wrong password")).status).toBe(401);
  }, 60_000);

  test("a known client still hits its own failure limit", async () => {
    const { server } = await start();
    expect((await attempt(server, "192.0.2.10", PASSWORD)).status).toBe(200);
    for (let i = 0; i < AUTH_RATE_LIMITS.loginFailures.limit; i++) {
      expect((await attempt(server, "192.0.2.10", "wrong password")).status).toBe(401);
    }
    expect((await attempt(server, "192.0.2.10", PASSWORD)).status).toBe(429);
  }, 60_000);

  test("a success from one IP does not exempt another, and a wrong password exempts nobody", async () => {
    const { server, kv } = await start();
    const key = new Bun.CryptoHasher("sha256").update("victim@example.com").digest("hex");
    expect((await attempt(server, "192.0.2.20", "wrong password")).status).toBe(401);
    expect((await attempt(server, "192.0.2.10", PASSWORD)).status).toBe(200);
    await kv.del(`ratelimit:${AUTH_RATE_LIMITS.loginAccount.name}:${key}`);
    await lock(server);
    expect((await attempt(server, "192.0.2.10", PASSWORD)).status).toBe(200);
    expect((await attempt(server, "192.0.2.11", PASSWORD)).status).toBe(429);
    expect((await attempt(server, "192.0.2.20", PASSWORD)).status).toBe(429);
  }, 60_000);

  test("a success does not reset the account counter", async () => {
    const { server, kv } = await start();
    const key = new Bun.CryptoHasher("sha256").update("victim@example.com").digest("hex");
    for (let i = 0; i < 3; i++) await attempt(server, `198.51.100.${i + 1}`, "wrong password");
    expect((await attempt(server, "203.0.113.2", PASSWORD)).status).toBe(200);
    const counter = await kv.increment(`ratelimit:${AUTH_RATE_LIMITS.loginAccount.name}:${key}`, 1);
    expect(counter.count).toBe(5);
  }, 60_000);

  test("the known-client key is a hash with a 30-day expiry", async () => {
    const { server, recorder } = await start();
    expect((await attempt(server, "192.0.2.10", PASSWORD)).status).toBe(200);
    const entry = recorder.writes.find(({ key }) => key.startsWith("login-known:"));
    expect(entry?.key).toMatch(/^login-known:[0-9a-f]{64}$/);
    expect(entry?.ttlMs).toBe(30 * 24 * 60 * 60_000);
  }, 60_000);

  test("with the store down logins still work (ADR 0003)", async () => {
    const { kv } = make();
    const down = async () => {
      throw new Error("redis down");
    };
    const { server, client } = await boot({
      kv: { ...kv, get: down, set: down, del: down, increment: down },
      trustedProxies: new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]),
    });
    await client("victim@example.com");
    expect((await attempt(server, "198.51.100.1", "wrong password")).status).toBe(401);
    expect((await attempt(server, "198.51.100.2", PASSWORD)).status).toBe(200);
  });

  test("the account key holds a hash, never the e-mail", async () => {
    const { server, recorder } = await start();
    await attempt(server, "198.51.100.1", "wrong password");
    expect(recorder.keys.size).toBeGreaterThan(0);
    for (const key of recorder.keys) expect(key).not.toContain("victim");
  });
});

describe.each(kvNamed)("logout and denylist (%s)", (_name, { make }) => {
  test("an access token captured before logout is rejected afterwards, on every protected route", async () => {
    const { kv } = make();
    const { server, client } = await boot({ kv });
    const ann = await client("ann@example.com");
    const stolen = ann.cookies.get(ACCESS_COOKIE) as string;
    const refresh = ann.cookies.get(REFRESH_COOKIE) as string;
    const replay = (path: string) =>
      raw(server, "GET", path, { headers: { cookie: `${ACCESS_COOKIE}=${stolen}` } });

    expect((await replay("/auth/me")).status).toBe(200);
    expect((await ann.request("POST", "/auth/logout")).status).toBe(204);

    for (const path of ["/auth/me", "/images", "/operations", "/keys/active"]) {
      expect([path, (await replay(path)).status]).toEqual([path, 401]);
    }
    // The refresh token died with the session, too.
    const reuse = await raw(server, "POST", "/auth/refresh", {
      headers: { origin: TEST_ORIGIN, cookie: `${REFRESH_COOKIE}=${refresh}` },
    });
    expect(reuse.status).toBe(401);
  });

  test("the denylist entry expires with the token and holds only its id", async () => {
    const { kv, prefix } = make();
    const recorder = recordingStore(kv);
    const { client } = await boot({ kv: recorder.store });
    const ann = await client("ann@example.com");
    const token = ann.cookies.get(ACCESS_COOKIE) as string;
    const jti = JSON.parse(Buffer.from(token.split(".")[1] as string, "base64url").toString()).jti;
    await ann.request("POST", "/auth/logout");
    const entry = recorder.writes.find(({ key }) => key.startsWith("auth:denylist:"));
    expect(entry).toEqual({ key: `auth:denylist:${jti}`, value: "1", ttlMs: expect.any(Number) });
    expect(entry?.ttlMs).toBeGreaterThan(0);
    expect(entry?.ttlMs).toBeLessThanOrEqual(15 * 60_000);
    if (redis && prefix) {
      const ttl = Number(await redis.send("PTTL", [`${prefix}auth:denylist:${jti}`]));
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(15 * 60_000);
    }
  });

  test("logging out one session leaves another session of the same user alone", async () => {
    const { kv } = make();
    const { server, client } = await boot({ kv });
    const ann = await client("ann@example.com");
    const second = new Client(server.url, "ann@example.com");
    await second.signIn();
    await ann.request("POST", "/auth/logout");
    expect((await second.request("GET", "/auth/me")).status).toBe(200);
  });
});

describe.each(kvNamed)("refresh token reuse revokes access tokens (%s)", (_name, { make }) => {
  const bootWithoutGrace = (kv: KeyValueStore) =>
    boot({ kv, refreshTokens: createMemoryRefreshTokenRepository({ reuseGraceMs: 0 }) });
  const replay = (server: { url: URL }, token: string, path = "/auth/me") =>
    raw(server, "GET", path, { headers: { cookie: `${ACCESS_COOKIE}=${token}` } });
  const refreshWith = (server: { url: URL }, token: string) =>
    raw(server, "POST", "/auth/refresh", {
      headers: { origin: TEST_ORIGIN, cookie: `${REFRESH_COOKIE}=${token}` },
    });

  /** Signs in, rotates once and replays the first refresh token, the way a thief would. */
  async function reuse(server: { url: URL }, ann: Client) {
    const stolen = ann.cookies.get(REFRESH_COOKIE) as string;
    expect((await ann.request("POST", "/auth/refresh")).status).toBe(200);
    expect((await refreshWith(server, stolen)).status).toBe(401);
  }

  test("every access token of the user stops working, on every protected route; other users are untouched", async () => {
    const { kv } = make();
    const { server, client } = await bootWithoutGrace(kv);
    const ann = await client("ann@example.com");
    const second = new Client(server.url, "ann@example.com");
    await second.signIn();
    const bob = await client("bob@example.com");
    const annTokens = [ann, second].map((c) => c.cookies.get(ACCESS_COOKIE) as string);
    for (const token of annTokens) expect((await replay(server, token)).status).toBe(200);

    await reuse(server, ann);
    // The token issued by the rotation just before the reuse is cut off too.
    annTokens.push(ann.cookies.get(ACCESS_COOKIE) as string);

    for (const token of annTokens) {
      for (const path of ["/auth/me", "/images", "/operations", "/keys/active"]) {
        expect([path, (await replay(server, token, path)).status]).toEqual([path, 401]);
      }
    }
    expect((await bob.request("GET", "/auth/me")).status).toBe(200);
  });

  test("signing in again after the revocation gives a working session", async () => {
    const { kv } = make();
    const { server, client } = await bootWithoutGrace(kv);
    const ann = await client("ann@example.com");
    await reuse(server, ann);
    // Tokens carry whole seconds: one issued in the second of the revocation counts as revoked.
    await Bun.sleep(1_100);
    const again = new Client(server.url, "ann@example.com");
    await again.signIn();
    expect((await again.request("GET", "/auth/me")).status).toBe(200);
  });

  test("a superseded refresh token (two tabs) does not revoke anything", async () => {
    const { kv } = make();
    const { server, client } = await boot({ kv });
    const ann = await client("ann@example.com");
    const access = ann.cookies.get(ACCESS_COOKIE) as string;
    const old = ann.cookies.get(REFRESH_COOKIE) as string;
    expect((await ann.request("POST", "/auth/refresh")).status).toBe(200);
    expect((await refreshWith(server, old)).status).toBe(401);
    expect((await replay(server, access)).status).toBe(200);
  });

  test("the marker holds a user id and an epoch second, and expires with the longest access token", async () => {
    const { kv, prefix } = make();
    const recorder = recordingStore(kv);
    const { server, client } = await bootWithoutGrace(recorder.store);
    const ann = await client("ann@example.com");
    const userId = AuthResponse.parse(await (await ann.request("GET", "/auth/me")).json()).user.id;
    await reuse(server, ann);
    const entry = recorder.writes.find(({ key }) => key.startsWith("auth:revoked-before:"));
    expect(entry).toEqual({
      key: `auth:revoked-before:${userId}`,
      value: expect.stringMatching(/^\d{10}$/),
      ttlMs: 15 * 60_000,
    });
    if (redis && prefix) {
      const ttl = Number(await redis.send("PTTL", [`${prefix}auth:revoked-before:${userId}`]));
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(15 * 60_000);
    }
  });

  test("with the store down the refresh token is still revoked and access tokens fail open (ADR 0003)", async () => {
    const { kv } = make();
    let down = false;
    const fail = async () => {
      throw new Error("redis down");
    };
    const flaky: KeyValueStore = {
      get: (key) => (down ? fail() : kv.get(key)),
      set: (key, value, ttlMs) => (down ? fail() : kv.set(key, value, ttlMs)),
      del: (key) => kv.del(key),
      increment: (key, ttlMs) => (down ? fail() : kv.increment(key, ttlMs)),
      ping: () => kv.ping(),
    };
    const { server, client } = await bootWithoutGrace(flaky);
    const ann = await client("ann@example.com");
    const access = ann.cookies.get(ACCESS_COOKIE) as string;
    const stolen = ann.cookies.get(REFRESH_COOKIE) as string;
    expect((await ann.request("POST", "/auth/refresh")).status).toBe(200);
    const rotated = ann.cookies.get(REFRESH_COOKIE) as string;

    down = true;
    expect((await refreshWith(server, stolen)).status).toBe(401);
    // The session cannot be extended: Postgres revoked the family without Redis.
    expect((await refreshWith(server, rotated)).status).toBe(401);
    // No marker could be written, so the already issued token lives on until it expires.
    expect((await replay(server, access)).status).toBe(200);
  });
});

describe.each(kvNamed)("Redis holds hashes and ids only (%s)", (_name, { make }) => {
  const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  const allowed = [
    /^ratelimit:[a-z0-9-]+:[0-9a-f]{64}$/,
    /^login-known:[0-9a-f]{64}$/,
    new RegExp(`^auth:denylist:${UUID}$`),
    new RegExp(`^auth:revoked-before:${UUID}$`),
    new RegExp(`^op:${UUID}:(message|key|revealed|view|progress)$`),
  ];

  test("every key the API writes in a full session is a hash or an id, and no value is personal data", async () => {
    const { kv, prefix } = make();
    const recorder = recordingStore(kv);
    const operations = createMemoryOperationRepository();
    const { server } = await boot({
      kv: recorder.store,
      trustedProxies: loopback,
      operations,
    });
    const email = `person-${crypto.randomUUID()}@example.com`;
    const password = `pw-${crypto.randomUUID()}`;
    const ip = "203.0.113.77";
    const ann = new TestClient(server.url, email);
    const headers = { "x-client-ip": ip, "content-type": "application/json" };
    const post = (path: string, body: unknown) =>
      ann.request("POST", path, { headers, body: JSON.stringify(body) });

    await post("/auth/register", { email, password });
    await post("/auth/login", { email, password: "wrong wrong wrong" });
    const login = await post("/auth/login", { email, password });
    expect(login.status).toBe(200);
    ann.userId = AuthResponse.parse(await login.json()).user.id;
    const png = await encodePng(pixels(256, 256));
    const image = await ann.uploadMeta(png);
    const issued = (await (await post("/keys", {})).json()) as { key: string };
    await post("/keys/verify", { key: issued.key });
    const encode = OperationAccepted.parse(
      await (
        await post("/operations/encode", {
          imageId: image.id,
          layers: [{ method: lsb, message: SECRET }],
          key: issued.key,
        })
      ).json(),
    );
    await post("/operations/decode", { imageId: image.id, method: "auto", key: issued.key });
    await post("/experiments", { mode: "A", imageId: image.id, message: SECRET });
    await createTestMessageHandoff(recorder.store).putRevealed(encode.id, { lsb: SECRET });
    await post("/auth/refresh", {});
    // A finished operation is cached as `op:{id}:view`; reading it is what writes the entry.
    operations.patch(encode.id, { status: "succeeded" });
    expect((await ann.request("GET", `/operations/${encode.id}`)).status).toBe(200);
    await post("/auth/logout", {});
    expect(recorder.keys.has(`op:${encode.id}:view`)).toBe(true);

    expect(recorder.keys.size).toBeGreaterThan(5);
    for (const key of recorder.keys) {
      expect([key, allowed.some((pattern) => pattern.test(key))]).toEqual([key, true]);
      for (const personal of [
        email,
        email.split("@")[0] as string,
        ip,
        password,
        image.id,
        ann.userId,
      ]) {
        expect(key).not.toContain(personal);
      }
    }
    // Values: the handoff keys carry the message and the stego key only sealed (#97); nothing carries who the user is.
    // The cached view holds the owner's id by design (it answers the ownership check), so that one value is
    // allowed to hold it; it still holds no e-mail, IP or password.
    for (const { key, value } of recorder.writes) {
      const personal = key.endsWith(":view")
        ? [email, ip, password]
        : [email, ip, password, ann.userId];
      for (const item of personal) {
        expect([key, value.includes(item)]).toEqual([key, false]);
      }
      expect([key, value.includes(SECRET)]).toEqual([key, false]);
      expect([key, value.includes(issued.key.slice(3))]).toEqual([key, false]);
      if (/:(message|key|revealed)$/.test(key))
        expect([key, /^[A-Za-z0-9_-]{44,}$/.test(value)]).toEqual([key, true]);
    }

    if (redis && prefix) {
      const stored = (await redis.send("KEYS", [`${prefix}*`])) as string[];
      expect(stored.length).toBeGreaterThan(0);
      for (const full of stored) {
        const key = full.slice(prefix.length);
        expect([key, allowed.some((pattern) => pattern.test(key))]).toEqual([key, true]);
      }
    }
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------------
// Account keys (ADR 12): the user key and image keys stay out of Postgres, logs, params, results and
// Redis key names; receipts and key versions are owner-scoped
// ---------------------------------------------------------------------------------------------------
describe.each(dbBackends)("account keys and placements (%s)", (_name, backend) => {
  const forms = (bytes: Uint8Array) => {
    const buf = Buffer.from(bytes);
    return [buf.toString("base64"), buf.toString("base64url"), buf.toString("hex")];
  };

  async function dump(deps: ServerDeps): Promise<string> {
    if (!sql) {
      const ops = deps.operations as MemoryOperationRepository;
      return JSON.stringify(ops);
    }
    const tables = (await sql`
      SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()
    `) as { name: string }[];
    const rows: string[] = [];
    for (const { name } of tables) {
      const found = (await sql.unsafe(`SELECT to_jsonb(t)::text AS row FROM "${name}" t`)) as {
        row: string;
      }[];
      rows.push(...found.map(({ row }) => row));
    }
    return rows.join("\n");
  }

  test("no user key or image key in Postgres, params, results, logs or Redis; receipts are owner-scoped", async () => {
    const recorder = recordingStore(createMemoryStore());
    const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
    const original = Object.fromEntries(consoleMethods.map((m) => [m, console[m]]));
    const logged: unknown[][] = [];
    for (const m of consoleMethods) console[m] = (...args: unknown[]) => void logged.push(args);
    try {
      const { deps, client } = await boot({ kv: recorder.store, ...(await backend()) });
      const ann = await client("ann@example.com");
      const bob = await client("bob@example.com");
      const issued = (await (await ann.postJson("/keys", {})).json()) as { key: string };
      const userKey = decodeKey(issued.key) as Uint8Array;
      await bob.postJson("/keys", {});
      const image = await ann.uploadMeta(await encodePng(pixels(256, 256)));

      // Encode with no key typed: the account key places the frame; Redis gets only the image key.
      const encode = OperationAccepted.parse(
        await (
          await ann.postJson("/operations/encode", {
            imageId: image.id,
            layers: [{ method: lsb, message: SECRET }],
          })
        ).json(),
      );
      const handoff = createTestMessageHandoff(recorder.store);
      const imageKey = (await handoff.getKey(encode.id)) as Uint8Array;
      expect(imageKey).toHaveLength(32);
      expect(Buffer.from(imageKey).equals(Buffer.from(userKey))).toBe(false);
      const view = await (await ann.request("GET", `/operations/${encode.id}`)).json();
      const params = EncodeParams.parse((view as { params: unknown }).params);
      const placement = params.placement as NonNullable<typeof params.placement>;
      expect(params.keyed).toBe(true);

      // The receipt opens the decode for its owner only. Bob gets key_invalid on his own image, and nothing is queued.
      const receipt = encodeReceipt(placement);
      const decode = await ann.postJson("/operations/decode", {
        imageId: image.id,
        method: "auto",
        receipt,
      });
      expect(decode.status).toBe(202);
      const decodeId = OperationAccepted.parse(await decode.json()).id;
      expect(await handoff.getKey(decodeId)).toEqual(imageKey);

      const bobImage = await bob.uploadMeta(await encodePng(pixels(64, 64)));
      const stolen = await bob.postJson("/operations/decode", {
        imageId: bobImage.id,
        method: "auto",
        receipt,
      });
      expect(stolen.status).toBe(400);
      expect(await errorCode(stolen)).toBe("key_invalid");
      // And ann's image stays 404 to bob, receipt or not.
      const foreign = await bob.postJson("/operations/decode", {
        imageId: image.id,
        method: "auto",
        receipt,
      });
      expect(foreign.status).toBe(404);
      const bobOps = await (await bob.request("GET", "/operations")).text();
      expect(bobOps).not.toContain(placement.salt);

      // A recipe is all bob needs (ADR 13): it opens his own upload of the image with the same image key.
      const recipe = encodeRecipe({ placement, imageKey });
      const shared = await bob.postJson("/operations/decode", {
        imageId: bobImage.id,
        method: "auto",
        recipe,
      });
      expect(shared.status).toBe(202);
      expect(await handoff.getKey(OperationAccepted.parse(await shared.json()).id)).toEqual(
        imageKey,
      );

      // Neither key shows up anywhere the app writes or answers.
      const answers = [
        JSON.stringify(view),
        await (await ann.request("GET", "/operations")).text(),
        await (await ann.request("GET", "/keys")).text(),
        await (await ann.request("GET", `/operations/${decodeId}`)).text(),
      ];
      const stored = await dump(deps);
      const redisKeys = [...recorder.keys].join("\n");
      const redisValues = recorder.writes.map(({ value }) => value).join("\n");
      for (const secret of [userKey, imageKey]) {
        for (const form of [...forms(secret), recipe.slice(3)]) {
          for (const [where, text] of [
            ["postgres", stored],
            ["answers", answers.join("\n")],
            ["logs", JSON.stringify(logged)],
            ["redis keys", redisKeys],
            ["redis values", redisValues],
          ] as const) {
            expect([where, text.includes(form)]).toEqual([where, false]);
          }
        }
      }
      // Redis key names carry operation ids only.
      for (const key of recorder.keys) {
        expect([
          key,
          /^(ratelimit:[a-z0-9-]+:[0-9a-f]{64}|login-known:[0-9a-f]{64}|op:[0-9a-f-]{36}:(message|key|view|revealed|progress))$/.test(
            key,
          ),
        ]).toEqual([key, true]);
      }
    } finally {
      for (const m of consoleMethods) console[m] = original[m] as never;
    }
  }, 30_000);

  test("after a revoke every receipt and placement is key_revoked; after a rotation old receipts still work", async () => {
    const { client } = await boot(await backend());
    const ann = await client("ann@example.com");
    await ann.postJson("/keys", {});
    const image = await ann.uploadMeta(await encodePng(pixels(128, 128)));
    const encoded = OperationAccepted.parse(
      await (
        await ann.postJson("/operations/encode", {
          imageId: image.id,
          layers: [{ method: lsb, message: "x" }],
        })
      ).json(),
    );
    const view = (await (await ann.request("GET", `/operations/${encoded.id}`)).json()) as {
      params: unknown;
    };
    const receipt = encodeReceipt(EncodeParams.parse(view.params).placement as never);
    const decodeWith = () =>
      ann.postJson("/operations/decode", { imageId: image.id, method: "auto", receipt });

    expect((await ann.postJson("/keys/rotate", {})).status).toBe(200);
    expect((await decodeWith()).status).toBe(202);

    expect((await ann.request("DELETE", "/keys/active")).status).toBe(204);
    const revoked = await decodeWith();
    expect(revoked.status).toBe(403);
    expect(await errorCode(revoked)).toBe("key_revoked");
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------------
// The hidden message stays out of Postgres, the logs and (after its TTL) Redis
// ---------------------------------------------------------------------------------------------------
describe.each(kvNamed)("the hidden message after its TTL (%s)", (_name, { name, make }) => {
  const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
  // biome-ignore lint/suspicious/noConsole: the test captures what the API logs.
  const original = Object.fromEntries(consoleMethods.map((m) => [m, console[m]]));
  const logged: unknown[][] = [];
  const startCapture = () => {
    for (const m of consoleMethods) console[m] = (...args: unknown[]) => void logged.push(args);
  };
  const stopCapture = () => {
    for (const m of consoleMethods) console[m] = original[m] as never;
  };
  afterEach(stopCapture);

  const needles = [
    SECRET,
    JSON.stringify(SECRET).slice(1, -1),
    Buffer.from(SECRET).toString("base64"),
  ];
  const hasSecret = (text: string) => needles.some((needle) => text.includes(needle));

  /** Every row of every table in the test schema, as text. */
  async function postgresDump(): Promise<string[]> {
    if (!sql) return [];
    const tables = (await sql`
      SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()
    `) as { name: string }[];
    const rows: string[] = [];
    for (const { name } of tables) {
      const found = (await sql.unsafe(`SELECT to_jsonb(t)::text AS row FROM "${name}" t`)) as {
        row: string;
      }[];
      rows.push(...found.map(({ row }) => row));
    }
    return rows;
  }

  test("message and revealed text live in Redis with a TTL, never in Postgres or logs, and are gone after it", async () => {
    const { kv, prefix } = make();
    // A clock the memory store follows; Redis expires on its own, so its TTL is checked with PTTL and then cut short.
    let now = Date.now();
    const store = name === "memory" ? createMemoryStore(() => now) : kv;
    const recorder = recordingStore(store);
    const backend = sql
      ? async () => {
          await sql`TRUNCATE users CASCADE`;
          return {
            users: createUserRepository(sql),
            refreshTokens: createRefreshTokenRepository(sql),
            images: createImageRepository(sql),
            operations: createOperationRepository(sql),
            userKeys: createUserKeyRepository(sql),
          };
        }
      : async () => ({});
    const { deps, client } = await boot({
      kv: recorder.store,
      operations: createMemoryOperationRepository(),
      ...(await backend()),
    });
    startCapture();
    const ann = await client("ann@example.com");
    const image = await ann.uploadMeta(await encodePng(pixels(256, 256)));
    const handoff = createTestMessageHandoff(recorder.store);

    const encode = OperationAccepted.parse(
      await (
        await ann.postJson("/operations/encode", {
          imageId: image.id,
          layers: [{ method: lsb, message: SECRET }],
        })
      ).json(),
    );
    const decode = OperationAccepted.parse(
      await (
        await ann.postJson("/operations/decode", { imageId: image.id, method: "auto" })
      ).json(),
    );
    const experiment = OperationAccepted.parse(
      await (
        await ann.postJson("/experiments", { mode: "A", imageId: image.id, message: SECRET })
      ).json(),
    );
    // What the worker does when a decode finishes.
    await handoff.putRevealed(decode.id, { lsb: SECRET });
    const ops = deps.operations as Partial<MemoryOperationRepository>;
    ops.patch?.(decode.id, { status: "succeeded" });

    // While alive: the API hands the revealed message to its owner, and the others carry none.
    expect(await handoff.getMessages(encode.id)).toEqual([SECRET]);
    expect(await handoff.getMessages(experiment.id)).toEqual([SECRET]);
    expect(hasSecret(await (await ann.request("GET", `/operations/${decode.id}`)).text())).toBe(
      // Only a finished decode shows it, and only the memory repository can be finished from here.
      ops.patch !== undefined,
    );
    expect(hasSecret(await (await ann.request("GET", `/operations/${encode.id}`)).text())).toBe(
      false,
    );
    expect(
      hasSecret(await (await ann.request("GET", `/experiments/${experiment.id}`)).text()),
    ).toBe(false);
    for (const path of ["/operations", "/images"]) {
      expect(hasSecret(await (await ann.request("GET", path)).text())).toBe(false);
    }

    // Every write of the message carried a TTL no longer than the documented one.
    // The values are sealed (#97): no write carries the message in the clear, in any encoding.
    for (const { value } of recorder.writes) expect(hasSecret(value)).toBe(false);
    const secretWrites = recorder.writes.filter(({ key }) => /:(message|revealed)$/.test(key));
    expect(secretWrites.map(({ key }) => key.replace(/^op:[^:]+:/, "")).sort()).toEqual(
      ["message", "message", "revealed"].sort(),
    );
    for (const { key, ttlMs } of secretWrites) {
      expect(ttlMs).toBeDefined();
      expect(ttlMs as number).toBeLessThanOrEqual(
        key.endsWith(":revealed") ? REVEALED_TTL_MS : MESSAGE_TTL_MS,
      );
    }

    // Postgres and the logs never saw it.
    for (const row of await postgresDump()) expect(hasSecret(row)).toBe(false);
    expect(hasSecret(JSON.stringify(logged))).toBe(false);

    // After the TTL it is gone from Redis, and the API serves no trace of it.
    if (name === "memory") {
      now += MESSAGE_TTL_MS + 1;
    } else {
      const holders = (await redis?.send("KEYS", [`${prefix}op:*`])) as string[];
      expect(holders.length).toBeGreaterThan(0);
      for (const full of holders) {
        const ttl = Number(await redis?.send("PTTL", [full]));
        expect([full, ttl > 0]).toEqual([full, true]);
        await redis?.send("PEXPIRE", [full, "50"]);
      }
      await Bun.sleep(150);
    }
    expect(await handoff.getMessages(encode.id)).toBeNull();
    expect(await handoff.getMessages(experiment.id)).toBeNull();
    expect(await handoff.getRevealed(decode.id)).toBeNull();
    expect(hasSecret(await (await ann.request("GET", `/operations/${decode.id}`)).text())).toBe(
      false,
    );
    if (redis && prefix) {
      const left = (await redis.send("KEYS", [`${prefix}*`])) as string[];
      for (const full of left) expect(hasSecret((await redis.get(full)) ?? "")).toBe(false);
    }
    stopCapture();
  }, 30_000);

  test("a refused request leaves no message behind, and a deleted operation takes its revealed message along", async () => {
    const { kv } = make();
    const recorder = recordingStore(kv);
    const ops = createMemoryOperationRepository();
    const { deps, client } = await boot({ kv: recorder.store, operations: ops });
    const ann = await client("ann@example.com");
    const image = await ann.uploadMeta(await encodePng(pixels(8, 8)));
    // Too long for an 8 x 8 image: refused before anything is queued.
    const refused = await ann.postJson("/operations/encode", {
      imageId: image.id,
      layers: [{ method: lsb, message: SECRET.repeat(100) }],
    });
    expect(refused.status).toBe(422);
    expect(hasSecret(await refused.text())).toBe(false);
    for (const { key } of recorder.writes) expect(key.startsWith("op:")).toBe(false);

    const decode = OperationAccepted.parse(
      await (
        await ann.postJson("/operations/decode", { imageId: image.id, method: "auto" })
      ).json(),
    );
    ops.patch(decode.id, { status: "succeeded" });
    const handoff = createTestMessageHandoff(deps.kv);
    await handoff.putRevealed(decode.id, { lsb: SECRET });
    expect(hasSecret(await (await ann.request("GET", `/operations/${decode.id}`)).text())).toBe(
      true,
    );
    expect((await ann.request("DELETE", `/operations/${decode.id}`)).status).toBe(204);
    expect(await handoff.getRevealed(decode.id)).toBeNull();
  });
});

describe("responses with presigned URLs", () => {
  test("an image, an experiment and every JSON answer are marked no-store and nosniff where they must be", async () => {
    const { client } = await boot();
    const ann = await client("ann@example.com");
    const image = await ann.uploadMeta(await encodePng(pixels(256, 256)));
    const experiment = OperationAccepted.parse(
      await (
        await ann.postJson("/experiments", { mode: "A", imageId: image.id, message: SECRET })
      ).json(),
    );
    for (const path of [`/images/${image.id}`, `/experiments/${experiment.id}`]) {
      const res = await ann.request("GET", path);
      expect([path, res.status]).toEqual([path, 200]);
      expect([path, res.headers.get("cache-control")]).toEqual([path, "no-store"]);
      expect([path, res.headers.get("x-content-type-options")]).toEqual([path, "nosniff"]);
    }
    const missing = await ann.request("GET", `/images/${crypto.randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("x-content-type-options")).toBe("nosniff");
  });
});
