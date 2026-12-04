import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ApiError, IssuedKey, KeyStatus } from "@stego/contracts";
import type { UserKeyRepository } from "@stego/db";
import { createTestDatabase } from "@stego/db/testing";
import { createServer, type ServerDeps } from "../../app.ts";
import { Client, keyBackends } from "../../testing/key-client.ts";
import { testServerDeps } from "../../testing/server-deps.ts";
import { hashKey } from "./generate.ts";
import { createKeyService } from "./service.ts";

// Key distribution end to end (ADR 10, issue #58): uniqueness, assignment, rotation, revocation and
// lost or failed delivery. Memory repositories always; Postgres too when TEST_DATABASE_URL is set.
const testDb = createTestDatabase(6);
const backends = keyBackends(testDb);

beforeAll(async () => {
  await testDb?.setup();
});

afterAll(async () => {
  await testDb?.teardown();
});

// Sign-up is limited to 5 per IP per hour (auth routes), so one server can hold at most 5 users; the
// repository contract suite covers larger user counts.
const MAX_SIGN_UPS = 5;

describe.each(backends)("key distribution (%s)", (_name, makeOverrides) => {
  let server: ReturnType<typeof createServer> | undefined;
  let deps: ServerDeps;

  /** Starts a server; `wrap` can replace the key repository with a faulty one. */
  async function start(userCount: number, wrap?: (real: UserKeyRepository) => UserKeyRepository) {
    const overrides = await makeOverrides();
    const real = overrides.userKeys ?? testServerDeps().userKeys;
    deps = testServerDeps({ ...overrides, userKeys: wrap ? wrap(real) : real });
    server = createServer(deps);
    const url = server.url;
    const clients = Array.from(
      { length: userCount },
      (_, i) => new Client(url, `u${i}@example.com`),
    );
    for (const c of clients) await c.signIn();
    return { clients, real, keys: createKeyService({ keys: real }) };
  }

  async function stop() {
    await server?.stop(true);
    server = undefined;
  }

  const rotate = async (c: Client) =>
    IssuedKey.parse(await (await c.request("POST", "/keys/rotate")).json());

  test("many users issuing at once each get a distinct key that verifies only for its owner", async () => {
    const { clients, real, keys } = await start(MAX_SIGN_UPS);
    try {
      const issued = await Promise.all(clients.map((c) => c.issue()));
      expect(new Set(issued.map((k) => k.key)).size).toBe(clients.length);
      expect(new Set(issued.map((k) => k.fingerprint)).size).toBe(clients.length);

      for (const [i, owner] of clients.entries()) {
        const mine = issued[i] as IssuedKey;
        expect((await keys.verifyUserKey(owner.userId, mine.key)).ok).toBe(true);
        for (const [j, other] of clients.entries()) {
          if (i === j) continue;
          expect(await keys.verifyUserKey(other.userId, mine.key)).toEqual({
            ok: false,
            error: "key_invalid",
          });
        }
        expect((await real.findActiveByUser(owner.userId))?.key_hash).toBe(
          hashKey(mine.key) as string,
        );
      }
    } finally {
      await stop();
    }
  });

  test("five simultaneous issue requests from one user yield exactly one 201", async () => {
    const { clients, real } = await start(1);
    try {
      const [a] = clients as [Client];
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => a.request("POST", "/keys")),
      );
      const statuses = responses.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409, 409, 409, 409]);
      const winner = IssuedKey.parse(
        await (responses.find((r) => r.status === 201) as Response).json(),
      );
      expect((await real.findActiveByUser(a.userId))?.key_hash).toBe(hashKey(winner.key) as string);
    } finally {
      await stop();
    }
  });

  test("a response lost after issue leaves only a hash in storage and no way to read the key back", async () => {
    const { clients, real, keys } = await start(1);
    try {
      const [a] = clients as [Client];
      const lost = await a.request("POST", "/keys");
      expect(lost.status).toBe(201);
      const raw = IssuedKey.parse(await lost.json()).key; // the test stands in for a client that never saw it

      const stored = await real.findActiveByUser(a.userId);
      expect(stored?.key_hash).toBe(hashKey(raw) as string);
      expect(JSON.stringify(stored)).not.toContain(raw);

      const status = await a.request("GET", "/keys/active");
      expect(await status.text()).not.toContain(raw);
      const again = await a.request("POST", "/keys");
      expect(again.status).toBe(409);
      expect(await again.text()).not.toContain(raw);

      const fresh = await rotate(a);
      expect(fresh.key).not.toBe(raw);
      expect(await keys.verifyUserKey(a.userId, raw)).toEqual({ ok: false, error: "key_revoked" });
      expect((await keys.verifyUserKey(a.userId, fresh.key)).ok).toBe(true);
    } finally {
      await stop();
    }
  });

  test("rotating five times leaves only the newest key valid and links each key to its predecessor", async () => {
    const { clients, real, keys } = await start(1);
    try {
      const [a] = clients as [Client];
      const all = [await a.issue()];
      for (let i = 0; i < 5; i++) all.push(await rotate(a));
      expect(new Set(all.map((k) => k.key)).size).toBe(all.length);

      const verdicts = await Promise.all(all.map((k) => keys.verifyUserKey(a.userId, k.key)));
      expect(verdicts.map((v) => v.ok)).toEqual([false, false, false, false, false, true]);
      for (const v of verdicts.slice(0, -1)) expect(v).toEqual({ ok: false, error: "key_revoked" });

      const rows = await Promise.all(
        all.map((k) => real.findByUserAndHash(a.userId, hashKey(k.key) as string)),
      );
      expect(rows[0]?.rotated_from).toBeNull();
      for (let i = 1; i < rows.length; i++)
        expect(rows[i]?.rotated_from).toBe(rows[i - 1]?.id as string);
    } finally {
      await stop();
    }
  });

  test("simultaneous rotations leave exactly one working key", async () => {
    const { clients, keys } = await start(1);
    try {
      const [a] = clients as [Client];
      const first = await a.issue();
      const results = await Promise.all(
        Array.from({ length: 4 }, () => a.request("POST", "/keys/rotate")),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      const issued = [
        first,
        ...(await Promise.all(results.map(async (r) => IssuedKey.parse(await r.json())))),
      ];
      const verdicts = await Promise.all(issued.map((k) => keys.verifyUserKey(a.userId, k.key)));
      expect(verdicts.filter((v) => v.ok)).toHaveLength(1);
    } finally {
      await stop();
    }
  });

  test("revoking one user's key does not touch the others, and a re-issue gives a new working key", async () => {
    const { clients, keys } = await start(2);
    try {
      const [a, b] = clients as [Client, Client];
      const first = await a.issue();
      const theirs = await b.issue();
      expect((await a.request("DELETE", "/keys/active")).status).toBe(204);

      expect(await keys.verifyUserKey(a.userId, first.key)).toEqual({
        ok: false,
        error: "key_revoked",
      });
      expect((await keys.verifyUserKey(b.userId, theirs.key)).ok).toBe(true);

      const second = await a.issue();
      expect(second.key).not.toBe(first.key);
      expect((await keys.verifyUserKey(a.userId, second.key)).ok).toBe(true);
      expect(await keys.verifyUserKey(a.userId, first.key)).toEqual({
        ok: false,
        error: "key_revoked",
      });
    } finally {
      await stop();
    }
  });

  test("a repository failure during issue answers 500, leaves no key, and a retry succeeds", async () => {
    let failures = 1;
    const { clients, real } = await start(1, (repo) => ({
      ...repo,
      issue: async (userId, hash) => {
        if (failures-- > 0) throw new Error("database went away");
        return repo.issue(userId, hash);
      },
    }));
    try {
      const [a] = clients as [Client];
      const failed = await a.request("POST", "/keys");
      expect(failed.status).toBe(500);
      expect(ApiError.parse(await failed.json()).error.code).toBe("internal");
      expect(await real.findActiveByUser(a.userId)).toBeNull();
      expect((await a.request("GET", "/keys/active")).status).toBe(404);

      const retry = await a.issue();
      expect(
        KeyStatus.parse(await (await a.request("GET", "/keys/active")).json()).fingerprint,
      ).toBe(retry.fingerprint);
    } finally {
      await stop();
    }
  });

  test("a repository failure during rotate answers 500 and the old key keeps working", async () => {
    let failures = 1;
    const { clients, keys } = await start(1, (repo) => ({
      ...repo,
      rotate: async (userId, hash) => {
        if (failures-- > 0) throw new Error("database went away");
        return repo.rotate(userId, hash);
      },
    }));
    try {
      const [a] = clients as [Client];
      const first = await a.issue();
      expect((await a.request("POST", "/keys/rotate")).status).toBe(500);
      expect((await keys.verifyUserKey(a.userId, first.key)).ok).toBe(true);

      const next = await rotate(a);
      expect(await keys.verifyUserKey(a.userId, first.key)).toEqual({
        ok: false,
        error: "key_revoked",
      });
      expect((await keys.verifyUserKey(a.userId, next.key)).ok).toBe(true);
    } finally {
      await stop();
    }
  });

  test("a hash collision on both attempts answers 500 and stores no partial key", async () => {
    const { clients, real } = await start(1, (repo) => ({
      ...repo,
      issue: async () => ({ status: "hash_taken" }),
    }));
    try {
      const [a] = clients as [Client];
      const res = await a.request("POST", "/keys");
      expect(res.status).toBe(500);
      expect(ApiError.parse(await res.json()).error.code).toBe("internal");
      expect(await real.findActiveByUser(a.userId)).toBeNull();
    } finally {
      await stop();
    }
  });

  test("a hash collision on both rotate attempts answers 500 and keeps the active key", async () => {
    const { clients, keys } = await start(1, (repo) => ({
      ...repo,
      rotate: async () => ({ status: "hash_taken" }),
    }));
    try {
      const [a] = clients as [Client];
      const first = await a.issue();
      expect((await a.request("POST", "/keys/rotate")).status).toBe(500);
      expect((await keys.verifyUserKey(a.userId, first.key)).ok).toBe(true);
    } finally {
      await stop();
    }
  });
});

describe.skipIf(!testDb)("key distribution after account deletion (postgres)", () => {
  test("a deleted user's key no longer verifies and does not leak to others", async () => {
    const sql = testDb?.sql as NonNullable<typeof testDb>["sql"];
    const [, postgres] = backends as [unknown, (typeof backends)[number]];
    const overrides = await postgres[1]();
    const deps = testServerDeps(overrides);
    const server = createServer(deps);
    try {
      const [a, b] = [
        new Client(server.url, "gone@example.com"),
        new Client(server.url, "stay@example.com"),
      ];
      await Promise.all([a.signIn(), b.signIn()]);
      const mine = await a.issue();
      const theirs = await b.issue();
      const keys = createKeyService({ keys: deps.userKeys });

      await sql`DELETE FROM users WHERE id = ${a.userId}`;

      expect(await keys.verifyUserKey(a.userId, mine.key)).toEqual({
        ok: false,
        error: "key_invalid",
      });
      expect(await keys.verifyUserKey(b.userId, mine.key)).toEqual({
        ok: false,
        error: "key_invalid",
      });
      expect((await keys.verifyUserKey(b.userId, theirs.key)).ok).toBe(true);
    } finally {
      await server.stop(true);
    }
  });
});
