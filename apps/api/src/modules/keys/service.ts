import type { IssuedKey, KeyErrorCode, KeyStatus } from "@stego/contracts";
import type { UserKeyRepository } from "@stego/db";
import { generateKey, hashKey } from "./generate.ts";

export type IssueOutcome = { status: "issued"; key: IssuedKey } | { status: "has_active" };
export type RotateOutcome = { status: "rotated"; key: IssuedKey } | { status: "no_active" };
export type VerifyOutcome = { ok: true; keyId: string } | { ok: false; error: KeyErrorCode };

export interface KeyServiceDeps {
  keys: UserKeyRepository;
  /** Fresh key material; replaceable so tests can force a hash collision. */
  generate?: typeof generateKey;
}

export interface KeyService {
  issue(userId: string): Promise<IssueOutcome>;
  rotate(userId: string): Promise<RotateOutcome>;
  /** False when the user had no active key. */
  revoke(userId: string): Promise<boolean>;
  status(userId: string): Promise<KeyStatus | null>;
  /** Checks a presented key against the user's own keys (owner-scoped); used by encode and decode (#57). */
  verifyUserKey(userId: string, rawKey: string): Promise<VerifyOutcome>;
}

/** Another key already stores the hash of 256 random bits: not a real collision, so one retry is plenty. */
const HASH_TAKEN_ATTEMPTS = 2;

export function createKeyService({ keys, generate = generateKey }: KeyServiceDeps): KeyService {
  function issued(raw: string, row: { fingerprint: string; created_at: Date }): IssuedKey {
    return { key: raw, fingerprint: row.fingerprint, createdAt: row.created_at.toISOString() };
  }

  return {
    async issue(userId) {
      for (let attempt = 0; attempt < HASH_TAKEN_ATTEMPTS; attempt++) {
        const { raw, hash } = generate();
        const result = await keys.issue(userId, hash);
        if (result.status === "issued") return { status: "issued", key: issued(raw, result.key) };
        if (result.status === "has_active") return result;
      }
      throw new Error("Key generation kept colliding with stored hashes");
    },

    async rotate(userId) {
      for (let attempt = 0; attempt < HASH_TAKEN_ATTEMPTS; attempt++) {
        const { raw, hash } = generate();
        const result = await keys.rotate(userId, hash);
        if (result.status === "rotated") return { status: "rotated", key: issued(raw, result.key) };
        if (result.status === "no_active") return result;
      }
      throw new Error("Key generation kept colliding with stored hashes");
    },

    async revoke(userId) {
      return (await keys.revokeActive(userId)).status === "revoked";
    },

    async status(userId) {
      const key = await keys.findActiveByUser(userId);
      if (!key) return null;
      return {
        fingerprint: key.fingerprint,
        createdAt: key.created_at.toISOString(),
        lastUsedAt: key.last_used_at?.toISOString() ?? null,
      };
    },

    async verifyUserKey(userId, rawKey) {
      const hash = hashKey(rawKey);
      if (!hash) return { ok: false, error: "key_invalid" };
      const key = await keys.findByUserAndHash(userId, hash);
      if (!key) return { ok: false, error: "key_invalid" };
      if (key.revoked_at) return { ok: false, error: "key_revoked" };
      await keys.markUsed(key.id);
      return { ok: true, keyId: key.id };
    },
  };
}
