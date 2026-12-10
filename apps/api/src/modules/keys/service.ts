import type { IssuedKey, KeyErrorCode, KeyStatus, KeyVersion } from "@stego/contracts";
import type { SealedKey, UserKeyRepository, UserKeyRow } from "@stego/db";
import type { KeyEnvelope } from "./envelope.ts";
import { decodeKey, generateKey, hashKey } from "./generate.ts";

export type IssueOutcome = { status: "issued"; key: IssuedKey } | { status: "has_active" };
export type RotateOutcome = { status: "rotated"; key: IssuedKey } | { status: "no_active" };
export type VerifyOutcome = { ok: true; keyId: string } | { ok: false; error: KeyErrorCode };
/** A key version of any user opened from its envelope, for checking a recipe (ADR 13). */
export type OpenVersionOutcome =
  | { ok: true; keyId: string; userId: string; key: Uint8Array }
  | { ok: false; error: KeyErrorCode };
/**
 * `no_account_key`: no key was named and the user has no active key with an envelope (none at all, or a
 * legacy one). Encode then runs unkeyed, as before ADR 12.
 */
export type ResolveOutcome =
  | { ok: true; keyId: string; key: Uint8Array }
  | { ok: false; error: KeyErrorCode | "no_account_key" };

export interface KeyServiceDeps {
  keys: UserKeyRepository;
  /**
   * Seals new keys so the API can use them for their owner (ADR 12). Without it keys are issued the legacy
   * way, hash only, and `resolveAccountKey` finds none.
   */
  envelope?: KeyEnvelope;
  /** Fresh key material; replaceable so tests can force a hash collision. */
  generate?: typeof generateKey;
}

export interface KeyService {
  issue(userId: string): Promise<IssueOutcome>;
  rotate(userId: string): Promise<RotateOutcome>;
  /** False when the user had no active key. Wipes every envelope of the user either way (ADR 12). */
  revoke(userId: string): Promise<boolean>;
  status(userId: string): Promise<KeyStatus | null>;
  /** Every version of the user's key, newest first, without key material. */
  versions(userId: string): Promise<KeyVersion[]>;
  /** Checks a presented key against the user's own keys (owner-scoped) and records the use; used by encode (#57). */
  verifyUserKey(userId: string, rawKey: string): Promise<VerifyOutcome>;
  /**
   * The raw key of version `keyId` whoever owns it, opened from its envelope, for checking a recipe someone was
   * given (ADR 13). An unknown id, or a legacy version with no envelope, is `key_invalid`; a version whose
   * envelope a revoke wiped is `key_revoked`. Leaves `last_used_at` alone: call `markUsed` once the request
   * passed its checks. The caller must not hand the key on: it opens every image of that version.
   */
  openVersion(keyId: string): Promise<OpenVersionOutcome>;
  /** Records a use of a key that a check accepted (`last_used_at`, at most once a minute). */
  markUsed(keyId: string): Promise<void>;
  /** Same verdict as `verifyUserKey` but leaves `last_used_at` alone: for "is this my key?" checks, not real use. */
  checkUserKey(userId: string, rawKey: string): Promise<VerifyOutcome>;
  /**
   * The raw key of the user's active version, or of version `keyId`, opened from its envelope (ADR 12),
   * and marks it used. Owner-scoped: another user's version is `key_invalid`, like an unknown one. A
   * version whose envelope was wiped by a revoke is `key_revoked`. Throws when an envelope does not open
   * (the key encryption key changed), which is a server fault, not the caller's.
   */
  resolveAccountKey(userId: string, keyId?: string): Promise<ResolveOutcome>;
}

/** Another key already stores the hash of 256 random bits: not a real collision, so one retry is plenty. */
const HASH_TAKEN_ATTEMPTS = 2;

function versionStatus(row: UserKeyRow): KeyVersion["status"] {
  if (!row.revoked_at) return "active";
  return row.wrapped_key ? "retired" : "revoked";
}

export function createKeyService({
  keys,
  envelope,
  generate = generateKey,
}: KeyServiceDeps): KeyService {
  function issued(raw: string, row: { fingerprint: string; created_at: Date }): IssuedKey {
    return { key: raw, fingerprint: row.fingerprint, createdAt: row.created_at.toISOString() };
  }

  /** The envelope of a new key, for a row id chosen here because it is part of the associated data. */
  async function seal(userId: string, raw: string): Promise<SealedKey | undefined> {
    if (!envelope) return undefined;
    const id = crypto.randomUUID();
    // generate() produced it, so it decodes.
    return { id, wrappedKey: await envelope.wrap(userId, id, decodeKey(raw) as Uint8Array) };
  }

  async function check(userId: string, rawKey: string): Promise<VerifyOutcome> {
    const hash = hashKey(rawKey);
    if (!hash) return { ok: false, error: "key_invalid" };
    const key = await keys.findByUserAndHash(userId, hash);
    if (!key) return { ok: false, error: "key_invalid" };
    if (key.revoked_at) return { ok: false, error: "key_revoked" };
    return { ok: true, keyId: key.id };
  }

  /**
   * The raw key sealed in `row`, or null when it has no envelope: a legacy row, or one a revoke wiped, also
   * while it was being opened. Throws when an envelope does not open (the key encryption key changed).
   */
  async function open(row: UserKeyRow): Promise<Uint8Array | null> {
    if (!row.wrapped_key || !envelope) return null;
    const key = await envelope.unwrap(row.user_id, row.id, row.wrapped_key);
    if (!key) throw new Error("A stored key envelope did not open; check KEY_ENCRYPTION_KEY");
    // A revoke that committed while the envelope was being opened wins: read the row once more.
    const current = await keys.findOwnedById(row.user_id, row.id);
    if (!current?.wrapped_key) {
      key.fill(0);
      return null;
    }
    return key;
  }

  /** Why `open` found no key: an envelope that was there and is gone was wiped by a revoke. */
  const refusal = (row: UserKeyRow): KeyErrorCode =>
    row.revoked_at || (row.wrapped_key && envelope) ? "key_revoked" : "key_invalid";

  return {
    async issue(userId) {
      for (let attempt = 0; attempt < HASH_TAKEN_ATTEMPTS; attempt++) {
        const { raw, hash } = generate();
        const result = await keys.issue(userId, hash, await seal(userId, raw));
        if (result.status === "issued") return { status: "issued", key: issued(raw, result.key) };
        if (result.status === "has_active") return result;
      }
      throw new Error("Key generation kept colliding with stored hashes");
    },

    async rotate(userId) {
      for (let attempt = 0; attempt < HASH_TAKEN_ATTEMPTS; attempt++) {
        const { raw, hash } = generate();
        const result = await keys.rotate(userId, hash, await seal(userId, raw));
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

    async versions(userId) {
      return (await keys.listByUser(userId)).map((row) => ({
        id: row.id,
        fingerprint: row.fingerprint,
        status: versionStatus(row),
        sealed: row.wrapped_key !== null,
        createdAt: row.created_at.toISOString(),
        lastUsedAt: row.last_used_at?.toISOString() ?? null,
        rotatedFrom: row.rotated_from,
      }));
    },

    checkUserKey: check,

    async openVersion(keyId) {
      const row = await keys.findById(keyId);
      if (!row) return { ok: false, error: "key_invalid" };
      const opened = await open(row);
      if (!opened) return { ok: false, error: refusal(row) };
      return { ok: true, keyId: row.id, userId: row.user_id, key: opened };
    },

    markUsed: (keyId) => keys.markUsed(keyId),

    async verifyUserKey(userId, rawKey) {
      const outcome = await check(userId, rawKey);
      if (outcome.ok) await keys.markUsed(outcome.keyId);
      return outcome;
    },

    async resolveAccountKey(userId, keyId) {
      const row =
        keyId === undefined
          ? await keys.findActiveByUser(userId)
          : await keys.findOwnedById(userId, keyId);
      if (!row) return { ok: false, error: keyId === undefined ? "no_account_key" : "key_invalid" };
      const key = await open(row);
      if (!key) {
        if (keyId === undefined) return { ok: false, error: "no_account_key" };
        return { ok: false, error: refusal(row) };
      }
      await keys.markUsed(row.id);
      return { ok: true, keyId: row.id, key };
    },
  };
}
