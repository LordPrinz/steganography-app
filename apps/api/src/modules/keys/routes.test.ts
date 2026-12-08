import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ApiError, IssuedKey, KeyStatus, KeyVersionList } from "@stego/contracts";
import { createTestDatabase } from "@stego/db/testing";
import { createServer, type ServerDeps } from "../../app.ts";
import { createRateLimiter } from "../../lib/rate-limit.ts";
import { Client, keyBackends } from "../../testing/key-client.ts";
import { testServerDeps } from "../../testing/server-deps.ts";
import { KEY_RATE_LIMITS } from "./routes.ts";
import { createKeyService } from "./service.ts";

// Runs against the in-memory repositories, and again against Postgres when TEST_DATABASE_URL is set.
const testDb = createTestDatabase();
const backends = keyBackends(testDb);

beforeAll(async () => {
  await testDb?.setup();
});

afterAll(async () => {
  await testDb?.teardown();
});

describe.each(backends)("keys routes (%s)", (_name, makeOverrides) => {
  let server: ReturnType<typeof createServer>;
  let deps: ServerDeps;

  async function start() {
    deps = testServerDeps(await makeOverrides());
    server = createServer(deps);
    const a = new Client(server.url, "a@example.com");
    const b = new Client(server.url, "b@example.com");
    await a.signIn();
    await b.signIn();
    return { a, b };
  }

  async function stop() {
    await server.stop(true);
  }

  async function errorCode(res: Response) {
    return ApiError.parse(await res.json()).error.code;
  }

  test("every route needs a session", async () => {
    await start();
    try {
      const anon = new Client(server.url, "x@example.com");
      for (const [method, path] of [
        ["POST", "/keys"],
        ["GET", "/keys"],
        ["POST", "/keys/rotate"],
        ["POST", "/keys/verify"],
        ["GET", "/keys/active"],
        ["DELETE", "/keys/active"],
      ] as const) {
        const res = await anon.request(method, path);
        expect(res.status).toBe(401);
      }
    } finally {
      await stop();
    }
  });

  test("state-changing routes need the app's Origin", async () => {
    const { a } = await start();
    try {
      for (const [method, path] of [
        ["POST", "/keys"],
        ["POST", "/keys/rotate"],
        ["POST", "/keys/verify"],
        ["DELETE", "/keys/active"],
      ] as const) {
        const res = await a.request(method, path, { headers: { origin: "https://evil.example" } });
        expect(res.status).toBe(403);
        expect(await errorCode(res)).toBe("forbidden_origin");
      }
      expect((await a.request("GET", "/keys/active")).status).toBe(404);
    } finally {
      await stop();
    }
  });

  test("issues a key once, then answers 409", async () => {
    const { a } = await start();
    try {
      const res = await a.request("POST", "/keys");
      expect(res.status).toBe(201);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const issued = IssuedKey.parse(await res.json());
      expect(issued.key.startsWith("sk_")).toBe(true);

      const again = await a.request("POST", "/keys");
      expect(again.status).toBe(409);
      const text = await again.text();
      expect(text).not.toContain(issued.key);
      expect(ApiError.parse(JSON.parse(text)).error.code).toBe("key_exists");
    } finally {
      await stop();
    }
  });

  test("status shows the fingerprint and never the key", async () => {
    const { a, b } = await start();
    try {
      expect((await a.request("GET", "/keys/active")).status).toBe(404);
      const issued = await a.issue();
      const res = await a.request("GET", "/keys/active");
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const text = await res.text();
      expect(text).not.toContain(issued.key);
      expect(text).not.toContain("sk_");
      const status = KeyStatus.parse(JSON.parse(text));
      expect(status.fingerprint).toBe(issued.fingerprint);
      expect(status.lastUsedAt).toBeNull();
      // Another user has no key of their own.
      expect((await b.request("GET", "/keys/active")).status).toBe(404);
    } finally {
      await stop();
    }
  });

  test("rotation returns a new key and the old one becomes key_revoked", async () => {
    const { a } = await start();
    try {
      const keys = createKeyService({ keys: deps.userKeys });
      expect((await a.request("POST", "/keys/rotate")).status).toBe(404);

      const first = await a.issue();
      const res = await a.request("POST", "/keys/rotate");
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const second = IssuedKey.parse(await res.json());
      expect(second.key).not.toBe(first.key);
      expect(second.fingerprint).not.toBe(first.fingerprint);

      expect(await keys.verifyUserKey(a.userId, first.key)).toEqual({
        ok: false,
        error: "key_revoked",
      });
      expect((await keys.verifyUserKey(a.userId, second.key)).ok).toBe(true);
      const status = KeyStatus.parse(await (await a.request("GET", "/keys/active")).json());
      expect(status.fingerprint).toBe(second.fingerprint);
      expect(status.lastUsedAt).not.toBeNull();
    } finally {
      await stop();
    }
  });

  test("a lost response is recovered by rotating", async () => {
    const { a } = await start();
    try {
      await a.issue(); // the client never saw this key
      expect((await a.request("POST", "/keys")).status).toBe(409);
      const res = await a.request("POST", "/keys/rotate");
      expect(res.status).toBe(200);
      IssuedKey.parse(await res.json());
    } finally {
      await stop();
    }
  });

  test("revoking removes the active key; a new one can then be issued", async () => {
    const { a } = await start();
    try {
      const keys = createKeyService({ keys: deps.userKeys });
      expect((await a.request("DELETE", "/keys/active")).status).toBe(404);

      const first = await a.issue();
      const res = await a.request("DELETE", "/keys/active");
      expect(res.status).toBe(204);
      expect((await a.request("GET", "/keys/active")).status).toBe(404);
      expect((await a.request("POST", "/keys/rotate")).status).toBe(404);
      expect((await a.request("DELETE", "/keys/active")).status).toBe(404);
      expect(await keys.verifyUserKey(a.userId, first.key)).toEqual({
        ok: false,
        error: "key_revoked",
      });

      const next = await a.issue();
      expect(next.key).not.toBe(first.key);
    } finally {
      await stop();
    }
  });

  test("GET /keys lists the caller's versions with their status and no key material", async () => {
    const { a, b } = await start();
    try {
      const first = await a.issue();
      const res = await a.request("POST", "/keys/rotate");
      const second = IssuedKey.parse(await res.json());
      await b.issue();

      const listed = await a.request("GET", "/keys");
      expect(listed.status).toBe(200);
      expect(listed.headers.get("Cache-Control")).toBe("no-store");
      const body = await listed.text();
      expect(body).not.toContain(first.key);
      expect(body).not.toContain(second.key);
      const { versions } = KeyVersionList.parse(JSON.parse(body));
      expect(versions.map((v) => [v.fingerprint, v.status, v.sealed])).toEqual([
        [second.fingerprint, "active", true],
        [first.fingerprint, "retired", true],
      ]);
      expect(versions.every((v) => Object.keys(v).every((k) => !/key|wrapped/i.test(k)))).toBe(
        true,
      );

      // Revoke is the hard cutoff: every version loses its envelope.
      expect((await a.request("DELETE", "/keys/active")).status).toBe(204);
      const after = KeyVersionList.parse(await (await a.request("GET", "/keys")).json());
      expect(after.versions.map((v) => [v.status, v.sealed])).toEqual([
        ["revoked", false],
        ["revoked", false],
      ]);
      // b is untouched.
      const others = KeyVersionList.parse(await (await b.request("GET", "/keys")).json());
      expect(others.versions.map((v) => [v.status, v.sealed])).toEqual([["active", true]]);
    } finally {
      await stop();
    }
  });

  test("one user's key is unknown to another", async () => {
    const { a, b } = await start();
    try {
      const keys = createKeyService({ keys: deps.userKeys });
      const issued = await a.issue();
      const other = await b.issue();
      expect(other.key).not.toBe(issued.key);
      expect(await keys.verifyUserKey(b.userId, issued.key)).toEqual({
        ok: false,
        error: "key_invalid",
      });
    } finally {
      await stop();
    }
  });

  describe("verify", () => {
    const post = (client: Client, body: unknown) =>
      client.request("POST", "/keys/verify", {
        body: typeof body === "string" ? body : JSON.stringify(body),
        headers: { "content-type": "application/json" },
      });

    test("accepts the active key with 204 and no body", async () => {
      const { a } = await start();
      try {
        const issued = await a.issue();
        const res = await post(a, { key: issued.key });
        expect(res.status).toBe(204);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(await res.text()).toBe("");
        expect(
          KeyStatus.parse(await (await a.request("GET", "/keys/active")).json()).lastUsedAt,
        ).toBeNull();
      } finally {
        await stop();
      }
    });

    test("answers key_invalid for a malformed, unknown or foreign key, without echoing it", async () => {
      const { a, b } = await start();
      try {
        const issued = await a.issue();
        await b.issue();
        for (const key of ["nonsense", "sk_short", `${issued.key}x`]) {
          const res = await post(b, { key });
          expect(res.status).toBe(400);
          const text = await res.text();
          expect(text).not.toContain(key);
          expect(ApiError.parse(JSON.parse(text)).error.code).toBe("key_invalid");
        }
        const foreign = await post(b, { key: issued.key });
        expect(foreign.status).toBe(400);
        expect(await errorCode(foreign)).toBe("key_invalid");
      } finally {
        await stop();
      }
    });

    test("answers key_revoked for a rotated or revoked key", async () => {
      const { a } = await start();
      try {
        const first = await a.issue();
        await a.request("POST", "/keys/rotate");
        const res = await post(a, { key: first.key });
        expect(res.status).toBe(403);
        const text = await res.text();
        expect(text).not.toContain(first.key);
        expect(ApiError.parse(JSON.parse(text)).error.code).toBe("key_revoked");
      } finally {
        await stop();
      }
    });

    test("rejects a body that is not {key} with invalid_request", async () => {
      const { a } = await start();
      try {
        for (const body of [
          "not json",
          {},
          { key: 1 },
          { key: "x".repeat(300) },
          { key: "a", extra: 1 },
        ]) {
          const res = await post(a, body);
          expect(res.status).toBe(400);
          expect(await errorCode(res)).toBe("invalid_request");
        }
      } finally {
        await stop();
      }
    });

    test("is rate limited per user", async () => {
      const { a, b } = await start();
      try {
        const limiter = createRateLimiter(deps.kv, KEY_RATE_LIMITS.verify);
        for (let i = 0; i < KEY_RATE_LIMITS.verify.limit; i++) await limiter.hit(a.userId);
        const res = await post(a, { key: "sk_x" });
        expect(res.status).toBe(429);
        expect(res.headers.get("retry-after")).not.toBeNull();
        expect((await post(b, { key: "sk_x" })).status).toBe(400);
      } finally {
        await stop();
      }
    });
  });

  test("changes are rate limited per user", async () => {
    const { a, b } = await start();
    try {
      const limiter = createRateLimiter(deps.kv, KEY_RATE_LIMITS.change);
      for (let i = 0; i < KEY_RATE_LIMITS.change.limit; i++) await limiter.hit(a.userId);
      const res = await a.request("POST", "/keys");
      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).not.toBeNull();
      expect((await b.request("POST", "/keys")).status).toBe(201);
    } finally {
      await stop();
    }
  });
});
