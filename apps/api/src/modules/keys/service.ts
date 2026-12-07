import type { IssuedKey, KeyErrorCode, KeyStatus } from "@stego/contracts";
import type { UserKeyRepository, UserKeyRow } from "@stego/db";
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
  /** Checks a presented key against the user's own keys (owner-scoped) and records the use; used by encode (#57). */
  verifyUserKey(userId: string, rawKey: string): Promise<VerifyOutcome>;
  /**
   * Accepts any key the app issued and has not revoked, whoever owns it: a decode needs only the key the message
   * was hidden with, which may be someone else's. Leaves `last_used_at` alone; call `markUsed` once the request
   * passed its other checks.
   */
  checkIssuedKey(rawKey: string): Promise<VerifyOutcome>;
  /** Records a use of a key that a check accepted (`last_used_at`, at most once a minute). */
  markUsed(keyId: string): Promise<void>;
  /** Same verdict as `verifyUserKey` but leaves `last_used_at` alone: for "is this my key?" checks, not real use. */
  checkUserKey(userId: string, rawKey: string): Promise<VerifyOutcome>;
}

/** Another key already stores the hash of 256 random bits: not a real collision, so one retry is plenty. */
const HASH_TAKEN_ATTEMPTS = 2;

export function createKeyService({ keys, generate = generateKey }: KeyServiceDeps): KeyService {
  function issued(raw: string, row: { fingerprint: string; created_at: Date }): IssuedKey {
    return { key: raw, fingerprint: row.fingerprint, createdAt: row.created_at.toISOString() };
  }

  async function check(
    rawKey: string,
    find: (hash: string) => Promise<UserKeyRow | null>,
  ): Promise<VerifyOutcome> {
    const hash = hashKey(rawKey);
    if (!hash) return { ok: false, error: "key_invalid" };
    const key = await find(hash);
    if (!key) return { ok: false, error: "key_invalid" };
    if (key.revoked_at) return { ok: false, error: "key_revoked" };
    return { ok: true, keyId: key.id };
  }

  const checkOwn = (userId: string, rawKey: string): Promise<VerifyOutcome> =>
    check(rawKey, (hash) => keys.findByUserAndHash(userId, hash));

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

    checkUserKey: checkOwn,

    async verifyUserKey(userId, rawKey) {
      const outcome = await checkOwn(userId, rawKey);
      if (outcome.ok) await keys.markUsed(outcome.keyId);
      return outcome;
    },

    checkIssuedKey: (rawKey) => check(rawKey, (hash) => keys.findByHash(hash)),

    markUsed: (keyId) => keys.markUsed(keyId),
  };
}
