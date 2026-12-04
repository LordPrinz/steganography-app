import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import { createUserRepository } from "./auth.ts";
import { createMemoryUserKeyRepository, createTestDatabase } from "./testing/index.ts";
import {
  hashOf,
  type UserKeyContractSetup,
  userKeyRepositoryContract,
} from "./testing/user-key-contract.ts";
import { createUserKeyRepository } from "./user-keys.ts";

// Needs TEST_DATABASE_URL for the Postgres half; skipped without it.
const testDb = createTestDatabase(6);
const db = testDb?.sql as SQL;

beforeAll(async () => {
  await testDb?.setup();
});

afterAll(async () => {
  await testDb?.teardown();
});

userKeyRepositoryContract("memory", async () => ({
  keys: createMemoryUserKeyRepository(),
  newUser: async () => crypto.randomUUID(),
}));

describe.skipIf(!testDb)("postgres", () => {
  let counter = 0;
  const newUser = async () =>
    (await createUserRepository(db).create(`user${counter++}@x.io`, "hash"))?.id ?? "";

  // Applies to every test in this describe, including the contract suite registered below.
  beforeEach(async () => {
    await db`TRUNCATE users CASCADE`;
  });

  // describe() inside describe() registers lazily, so the contract runs against the same database.
  userKeyRepositoryContract(
    "postgres",
    async (): Promise<UserKeyContractSetup> => ({ keys: createUserKeyRepository(db), newUser }),
  );

  test("deleting a user removes all of its keys, active and revoked, and nobody else's", async () => {
    const keys = createUserKeyRepository(db);
    const [a, b] = [await newUser(), await newUser()];
    await keys.issue(a, hashOf(1));
    await keys.rotate(a, hashOf(2));
    await keys.issue(b, hashOf(3));

    await db`DELETE FROM users WHERE id = ${a}`;

    expect(await keys.findByUserAndHash(a, hashOf(1))).toBeNull();
    expect(await keys.findByUserAndHash(a, hashOf(2))).toBeNull();
    expect(await keys.findActiveByUser(a)).toBeNull();
    expect((await keys.findActiveByUser(b))?.key_hash).toBe(hashOf(3));
    const rows = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM user_keys`;
    expect(rows[0]?.n).toBe(1);
  });

  test("a hash freed by a deleted user can be issued again", async () => {
    const keys = createUserKeyRepository(db);
    const [a, b] = [await newUser(), await newUser()];
    await keys.issue(a, hashOf(1));
    await db`DELETE FROM users WHERE id = ${a}`;
    expect((await keys.issue(b, hashOf(1))).status).toBe("issued");
  });

  test("issuing to a user that does not exist is rejected and stores nothing", async () => {
    const keys = createUserKeyRepository(db);
    await expect(keys.issue(crypto.randomUUID(), hashOf(1))).rejects.toThrow();
    const rows = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM user_keys`;
    expect(rows[0]?.n).toBe(0);
  });

  test("a rotate that fails mid-transaction rolls back and leaves the old key active", async () => {
    const keys = createUserKeyRepository(db);
    const user = await newUser();
    await keys.issue(user, hashOf(1));

    // The failure injector: "not-a-hash" violates the key_hash CHECK constraint, so the rotate transaction
    // errors out and must roll back, including the revocation of the old key.
    await expect(keys.rotate(user, "not-a-hash")).rejects.toThrow();

    const active = await keys.findActiveByUser(user);
    expect(active?.key_hash).toBe(hashOf(1));
    expect(active?.revoked_at).toBeNull();
  });

  test("concurrent issues for one user store exactly one key", async () => {
    const keys = createUserKeyRepository(db);
    const user = await newUser();
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => keys.issue(user, hashOf(n))));
    expect(results.filter((r) => r.status === "issued")).toHaveLength(1);
    expect(results.filter((r) => r.status === "has_active")).toHaveLength(4);
    const rows = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM user_keys`;
    expect(rows[0]?.n).toBe(1);
  });
});
