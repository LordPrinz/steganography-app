import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import { createUserRepository } from "./auth.ts";
import { createTestDatabase } from "./testing/index.ts";
import { createUserKeyRepository, type UserKeyRepository } from "./user-keys.ts";

// Needs TEST_DATABASE_URL; skipped without it.
const testDb = createTestDatabase(4);
const db = testDb?.sql as SQL;

beforeAll(async () => {
  await testDb?.setup();
});

afterAll(async () => {
  await testDb?.teardown();
});

const hashOf = (n: number) => n.toString(16).padStart(64, "0");

describe.skipIf(!testDb)("user key repository (postgres)", () => {
  let keys: UserKeyRepository;
  let userId: string;
  let otherId: string;

  beforeEach(async () => {
    await db`TRUNCATE users CASCADE`;
    const users = createUserRepository(db);
    userId = (await users.create("a@x.io", "hash"))?.id ?? "";
    otherId = (await users.create("b@x.io", "hash"))?.id ?? "";
    keys = createUserKeyRepository(db);
  });

  test("issue stores the hash and derives the fingerprint", async () => {
    const key = await keys.issue(userId, hashOf(0xabcdef));
    expect(key?.key_hash).toBe(hashOf(0xabcdef));
    expect(key?.fingerprint).toBe("00000000");
    expect(key?.revoked_at).toBeNull();
    expect((await keys.findActiveByUser(userId))?.id).toBe(key?.id);
    expect((await keys.findByHash(hashOf(0xabcdef)))?.user_id).toBe(userId);
    expect(await keys.findActiveByUser(otherId)).toBeNull();
    expect(await keys.findByHash(hashOf(1))).toBeNull();
  });

  test("a user has one active key; a hash is stored once", async () => {
    expect(await keys.issue(userId, hashOf(1))).not.toBeNull();
    expect(await keys.issue(userId, hashOf(2))).toBeNull();
    expect(await keys.issue(otherId, hashOf(1))).toBeNull();
    expect(await keys.issue(otherId, hashOf(3))).not.toBeNull();
  });

  test("rejects a value that is not a SHA-256 hex digest", async () => {
    await expect(keys.issue(userId, "not-a-hash")).rejects.toThrow();
  });

  test("revokeActive keeps the row and allows a new key", async () => {
    await keys.issue(userId, hashOf(1));
    expect(await keys.revokeActive(userId)).toBe(true);
    expect(await keys.revokeActive(userId)).toBe(false);
    expect(await keys.findActiveByUser(userId)).toBeNull();
    expect((await keys.findByHash(hashOf(1)))?.revoked_at).toBeInstanceOf(Date);
    expect(await keys.issue(userId, hashOf(2))).not.toBeNull();
  });

  test("rotate revokes the old key and links the new one", async () => {
    const old = await keys.issue(userId, hashOf(1));
    const next = await keys.rotate(userId, hashOf(2));
    expect(next?.rotated_from).toBe(old?.id);
    expect((await keys.findActiveByUser(userId))?.id).toBe(next?.id);
    expect((await keys.findByHash(hashOf(1)))?.revoked_at).toBeInstanceOf(Date);
  });

  test("rotate without an active key, or with a taken hash, changes nothing", async () => {
    expect(await keys.rotate(userId, hashOf(2))).toBeNull();
    const old = await keys.issue(userId, hashOf(1));
    await keys.issue(otherId, hashOf(9));
    expect(await keys.rotate(userId, hashOf(9))).toBeNull();
    expect((await keys.findActiveByUser(userId))?.id).toBe(old?.id);
  });

  test("concurrent rotations leave exactly one active key", async () => {
    await keys.issue(userId, hashOf(1));
    const results = await Promise.all([
      keys.rotate(userId, hashOf(2)),
      keys.rotate(userId, hashOf(3)),
    ]);
    expect(results.every((r) => r !== null)).toBe(true);
    const active =
      await db`SELECT count(*)::int AS n FROM user_keys WHERE user_id = ${userId} AND revoked_at IS NULL`;
    expect(active[0].n).toBe(1);
  });

  test("markUsed sets last_used_at; deleting the user deletes its keys", async () => {
    const key = await keys.issue(userId, hashOf(1));
    await keys.markUsed(key?.id ?? "");
    expect((await keys.findByHash(hashOf(1)))?.last_used_at).toBeInstanceOf(Date);
    await db`DELETE FROM users WHERE id = ${userId}`;
    expect(await keys.findByHash(hashOf(1))).toBeNull();
  });
});
