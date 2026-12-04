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
    const result = await keys.issue(userId, hashOf(0xabcdef));
    expect(result.status).toBe("issued");
    const key = result.status === "issued" ? result.key : null;
    expect(key?.key_hash).toBe(hashOf(0xabcdef));
    expect(key?.fingerprint).toBe("00000000");
    expect(key?.revoked_at).toBeNull();
    expect((await keys.findActiveByUser(userId))?.id).toBe(key?.id);
    expect((await keys.findByUserAndHash(userId, hashOf(0xabcdef)))?.user_id).toBe(userId);
    expect(await keys.findActiveByUser(otherId)).toBeNull();
    expect(await keys.findByUserAndHash(userId, hashOf(1))).toBeNull();
  });

  test("lookup by hash is scoped to the owner", async () => {
    await keys.issue(userId, hashOf(1));
    expect(await keys.findByUserAndHash(otherId, hashOf(1))).toBeNull();
  });

  test("a user has one active key; a hash is stored once", async () => {
    expect((await keys.issue(userId, hashOf(1))).status).toBe("issued");
    expect(await keys.issue(userId, hashOf(2))).toEqual({ status: "has_active" });
    expect(await keys.issue(otherId, hashOf(1))).toEqual({ status: "hash_taken" });
    expect((await keys.issue(otherId, hashOf(3))).status).toBe("issued");
  });

  test("rejects a value that is not a lowercase SHA-256 hex digest", async () => {
    await expect(keys.issue(userId, "not-a-hash")).rejects.toThrow();
    await expect(keys.issue(userId, hashOf(0xabcdef).toUpperCase())).rejects.toThrow();
  });

  test("revokeActive keeps the row and allows a new key", async () => {
    await keys.issue(userId, hashOf(1));
    const revoked = await keys.revokeActive(userId);
    expect(revoked.status).toBe("revoked");
    expect(revoked.status === "revoked" && revoked.key.revoked_at).toBeInstanceOf(Date);
    expect(await keys.revokeActive(userId)).toEqual({ status: "no_active" });
    expect(await keys.findActiveByUser(userId)).toBeNull();
    expect((await keys.findByUserAndHash(userId, hashOf(1)))?.revoked_at).toBeInstanceOf(Date);
    expect((await keys.issue(userId, hashOf(2))).status).toBe("issued");
  });

  test("rotate revokes the old key and links the new one", async () => {
    const issued = await keys.issue(userId, hashOf(1));
    const oldId = issued.status === "issued" ? issued.key.id : "";
    const result = await keys.rotate(userId, hashOf(2));
    if (result.status !== "rotated") throw new Error(`unexpected ${result.status}`);
    expect(result.key.rotated_from).toBe(oldId);
    expect(result.previous.id).toBe(oldId);
    expect(result.previous.revoked_at).toBeInstanceOf(Date);
    expect((await keys.findActiveByUser(userId))?.id).toBe(result.key.id);
  });

  test("rotate without an active key, or with a taken hash, changes nothing", async () => {
    expect(await keys.rotate(userId, hashOf(2))).toEqual({ status: "no_active" });
    const issued = await keys.issue(userId, hashOf(1));
    await keys.issue(otherId, hashOf(9));
    expect(await keys.rotate(userId, hashOf(9))).toEqual({ status: "hash_taken" });
    expect((await keys.findActiveByUser(userId))?.id).toBe(
      issued.status === "issued" ? issued.key.id : "",
    );
  });

  test("concurrent rotations leave one active key and a linear rotated_from chain", async () => {
    await keys.issue(userId, hashOf(1));
    const results = await Promise.all([
      keys.rotate(userId, hashOf(2)),
      keys.rotate(userId, hashOf(3)),
    ]);
    expect(results.every((r) => r.status === "rotated")).toBe(true);
    const rows = await db<{ id: string; rotated_from: string | null; revoked_at: Date | null }[]>`
      SELECT id, rotated_from, revoked_at FROM user_keys WHERE user_id = ${userId}
    `;
    expect(rows.filter((r) => r.revoked_at === null)).toHaveLength(1);
    const roots = rows.filter((r) => r.rotated_from === null);
    expect(roots).toHaveLength(1);
    // Each key is the parent of at most one other: a chain, not a fork.
    const parents = rows.map((r) => r.rotated_from).filter((p) => p !== null);
    expect(new Set(parents).size).toBe(parents.length);
    expect(parents).toHaveLength(2);
  });

  test("concurrent revoke and rotate end consistently", async () => {
    await keys.issue(userId, hashOf(1));
    const [revoked, rotated] = await Promise.all([
      keys.revokeActive(userId),
      keys.rotate(userId, hashOf(2)),
    ]);
    const active = await db<{ n: number }[]>`
      SELECT count(*)::int AS n FROM user_keys WHERE user_id = ${userId} AND revoked_at IS NULL
    `;
    // Revoke first: rotate finds nothing and the user has no key. Rotate first: the new key is
    // active until revoke takes it, so revoke wins again; either way no half state remains.
    if (rotated.status === "no_active") {
      expect(revoked.status).toBe("revoked");
      expect(active[0]?.n).toBe(0);
    } else {
      expect(rotated.status).toBe("rotated");
      expect(revoked.status).toBe("revoked");
      expect(active[0]?.n).toBe(0);
    }
  });

  test("deleting a key row nulls rotated_from of its successor", async () => {
    const issued = await keys.issue(userId, hashOf(1));
    const result = await keys.rotate(userId, hashOf(2));
    await db`DELETE FROM user_keys WHERE id = ${issued.status === "issued" ? issued.key.id : ""}`;
    const key = await keys.findByUserAndHash(userId, hashOf(2));
    expect(key?.id).toBe(result.status === "rotated" ? result.key.id : "");
    expect(key?.rotated_from).toBeNull();
  });

  test("markUsed sets last_used_at once a minute; deleting the user deletes its keys", async () => {
    const issued = await keys.issue(userId, hashOf(1));
    const id = issued.status === "issued" ? issued.key.id : "";
    await keys.markUsed(id);
    const first = (await keys.findByUserAndHash(userId, hashOf(1)))?.last_used_at;
    expect(first).toBeInstanceOf(Date);
    await keys.markUsed(id);
    expect((await keys.findByUserAndHash(userId, hashOf(1)))?.last_used_at).toEqual(first as Date);
    await db`UPDATE user_keys SET last_used_at = now() - interval '2 minutes' WHERE id = ${id}`;
    await keys.markUsed(id);
    const later = (await keys.findByUserAndHash(userId, hashOf(1)))?.last_used_at as Date;
    expect(later.getTime()).toBeGreaterThan((first as Date).getTime() - 60_000);
    await db`DELETE FROM users WHERE id = ${userId}`;
    expect(await keys.findByUserAndHash(userId, hashOf(1))).toBeNull();
  });
});
