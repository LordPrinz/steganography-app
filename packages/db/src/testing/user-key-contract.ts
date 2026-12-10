import { describe, expect, test } from "bun:test";
import type { UserKeyRepository } from "../user-keys.ts";

export interface UserKeyContractSetup {
  keys: UserKeyRepository;
  /** Creates a user the repository can attach keys to. */
  newUser(): Promise<string>;
}

/** A distinct, valid SHA-256 hex digest for each n. */
export const hashOf = (n: number) => n.toString(16).padStart(64, "0");

/**
 * Behaviour every user key repository must share (ADR 10): key uniqueness, assignment to the owner,
 * rotation chains and revocation. Run it against the in-memory and the Postgres implementation.
 */
export function userKeyRepositoryContract(
  name: string,
  setup: () => Promise<UserKeyContractSetup>,
) {
  describe(`${name}: key distribution contract`, () => {
    test("many users each get a distinct key that only its owner can look up", async () => {
      const { keys, newUser } = await setup();
      const users = await Promise.all(Array.from({ length: 25 }, newUser));
      const issued = await Promise.all(users.map((id, i) => keys.issue(id, hashOf(i + 1))));
      expect(issued.every((r) => r.status === "issued")).toBe(true);

      const rows = issued.flatMap((r) => (r.status === "issued" ? [r.key] : []));
      expect(new Set(rows.map((r) => r.key_hash)).size).toBe(users.length);
      expect(new Set(rows.map((r) => r.id)).size).toBe(users.length);

      for (const [i, owner] of users.entries()) {
        const hash = hashOf(i + 1);
        expect((await keys.findByUserAndHash(owner, hash))?.user_id).toBe(owner);
        expect((await keys.findActiveByUser(owner))?.key_hash).toBe(hash);
        const stranger = users[(i + 1) % users.length] as string;
        expect(await keys.findByUserAndHash(stranger, hash)).toBeNull();
      }
    });

    test("lookup by id alone finds the version whoever owns it, revoked included", async () => {
      const { keys, newUser } = await setup();
      const [a, b] = [await newUser(), await newUser()];
      const first = await keys.issue(a as string, hashOf(1));
      const second = await keys.issue(b as string, hashOf(2));
      if (first.status !== "issued" || second.status !== "issued") throw new Error("not issued");
      await keys.revokeActive(b as string);
      expect((await keys.findById(first.key.id))?.user_id).toBe(a as string);
      const revoked = await keys.findById(second.key.id);
      expect(revoked?.user_id).toBe(b as string);
      expect(revoked?.revoked_at).toBeInstanceOf(Date);
      expect(await keys.findById(crypto.randomUUID())).toBeNull();
    });

    test("a hash that one user holds can never be issued to another, even once revoked", async () => {
      const { keys, newUser } = await setup();
      const [a, b] = [await newUser(), await newUser()];
      await keys.issue(a as string, hashOf(1));
      expect(await keys.issue(b as string, hashOf(1))).toEqual({ status: "hash_taken" });
      await keys.revokeActive(a as string);
      expect(await keys.issue(b as string, hashOf(1))).toEqual({ status: "hash_taken" });
      expect(await keys.findActiveByUser(b as string)).toBeNull();
    });

    test("rotating k times leaves only the newest active and a linear rotated_from chain", async () => {
      const { keys, newUser } = await setup();
      const user = await newUser();
      const first = await keys.issue(user, hashOf(1));
      const ids = [first.status === "issued" ? first.key.id : ""];
      const rotations = 6;
      for (let i = 2; i <= rotations + 1; i++) {
        const result = await keys.rotate(user, hashOf(i));
        if (result.status !== "rotated") throw new Error(`unexpected ${result.status}`);
        expect(result.key.rotated_from).toBe(ids.at(-1) ?? null);
        ids.push(result.key.id);
      }

      expect((await keys.findActiveByUser(user))?.id).toBe(ids.at(-1) as string);
      for (let i = 1; i <= rotations; i++) {
        const old = await keys.findByUserAndHash(user, hashOf(i));
        expect(old?.id).toBe(ids[i - 1] as string);
        expect(old?.revoked_at).toBeInstanceOf(Date);
      }
      const newest = await keys.findByUserAndHash(user, hashOf(rotations + 1));
      expect(newest?.revoked_at).toBeNull();
    });

    test("rotation by one user leaves every other user's key untouched", async () => {
      const { keys, newUser } = await setup();
      const [a, b] = [await newUser(), await newUser()];
      await keys.issue(a as string, hashOf(1));
      await keys.issue(b as string, hashOf(2));
      await keys.rotate(a as string, hashOf(3));
      await keys.revokeActive(a as string);
      expect((await keys.findActiveByUser(b as string))?.key_hash).toBe(hashOf(2));
    });

    test("revoking then issuing again gives a new active key and keeps the revoked one", async () => {
      const { keys, newUser } = await setup();
      const user = await newUser();
      await keys.issue(user, hashOf(1));
      await keys.revokeActive(user);
      expect(await keys.findActiveByUser(user)).toBeNull();

      const again = await keys.issue(user, hashOf(2));
      expect(again.status).toBe("issued");
      expect(again.status === "issued" && again.key.rotated_from).toBeNull();
      expect((await keys.findActiveByUser(user))?.key_hash).toBe(hashOf(2));
      expect((await keys.findByUserAndHash(user, hashOf(1)))?.revoked_at).toBeInstanceOf(Date);
    });

    test("envelopes are stored under the id the caller sealed them for", async () => {
      const { keys, newUser } = await setup();
      const user = await newUser();
      const first = { id: crypto.randomUUID(), wrappedKey: new Uint8Array(60).fill(1) };
      const issued = await keys.issue(user, hashOf(1), first);
      expect(issued.status === "issued" && issued.key.id).toBe(first.id);
      expect((await keys.findOwnedById(user, first.id))?.wrapped_key).toEqual(first.wrappedKey);

      const second = { id: crypto.randomUUID(), wrappedKey: new Uint8Array(60).fill(2) };
      const rotated = await keys.rotate(user, hashOf(2), second);
      expect(rotated.status === "rotated" && rotated.key.id).toBe(second.id);
      // Rotation retires the old key but keeps its envelope, so its images stay readable.
      const old = await keys.findOwnedById(user, first.id);
      expect(old?.revoked_at).toBeInstanceOf(Date);
      expect(old?.wrapped_key).toEqual(first.wrappedKey);

      // A legacy key has no envelope.
      const legacyUser = await newUser();
      const legacy = await keys.issue(legacyUser, hashOf(3));
      expect(legacy.status === "issued" && legacy.key.wrapped_key).toBeNull();
    });

    test("findOwnedById and listByUser never return another user's key", async () => {
      const { keys, newUser } = await setup();
      const [a, b] = [await newUser(), await newUser()];
      const issued = await keys.issue(a as string, hashOf(1));
      const id = issued.status === "issued" ? issued.key.id : "";
      await keys.rotate(a as string, hashOf(2));
      await keys.issue(b as string, hashOf(3));
      expect(await keys.findOwnedById(b as string, id)).toBeNull();
      expect(await keys.findOwnedById(a as string, crypto.randomUUID())).toBeNull();

      const versions = await keys.listByUser(a as string);
      expect(versions.map((k) => k.key_hash)).toEqual([hashOf(2), hashOf(1)]);
      expect(versions.every((k) => k.user_id === a)).toBe(true);
      expect(await keys.listByUser(crypto.randomUUID())).toEqual([]);
    });

    test("revoke wipes the envelope of every key of the user and of no one else", async () => {
      const { keys, newUser } = await setup();
      const [a, b] = [await newUser(), await newUser()];
      const sealed = (n: number) => ({
        id: crypto.randomUUID(),
        wrappedKey: new Uint8Array(60).fill(n),
      });
      await keys.issue(a as string, hashOf(1), sealed(1));
      await keys.rotate(a as string, hashOf(2), sealed(2));
      await keys.issue(b as string, hashOf(3), sealed(3));

      expect((await keys.revokeActive(a as string)).status).toBe("revoked");
      for (const key of await keys.listByUser(a as string)) {
        expect(key.wrapped_key).toBeNull();
        expect(key.revoked_at).toBeInstanceOf(Date);
      }
      expect((await keys.findActiveByUser(b as string))?.wrapped_key).toEqual(
        new Uint8Array(60).fill(3),
      );
    });

    test("a refused issue or rotate leaves no extra key behind", async () => {
      const { keys, newUser } = await setup();
      const [a, b] = [await newUser(), await newUser()];
      await keys.issue(a as string, hashOf(1));
      expect(await keys.issue(b as string, hashOf(1))).toEqual({ status: "hash_taken" });
      expect(await keys.findActiveByUser(b as string)).toBeNull();

      await keys.issue(b as string, hashOf(2));
      expect(await keys.rotate(b as string, hashOf(1))).toEqual({ status: "hash_taken" });
      expect((await keys.findActiveByUser(b as string))?.key_hash).toBe(hashOf(2));
    });
  });
}
