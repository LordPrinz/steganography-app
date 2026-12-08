import type { UserKeyRow } from "../types.ts";
import type { SealedKey, UserKeyRepository } from "../user-keys.ts";

const MARK_USED_INTERVAL_MS = 60_000;

/** In-process user key repository for tests; same semantics as the Postgres one (without the FK to users). */
export function createMemoryUserKeyRepository(): UserKeyRepository {
  const keys: UserKeyRow[] = [];
  const active = (userId: string) => keys.find((k) => k.user_id === userId && !k.revoked_at);

  const copy = (row: UserKeyRow): UserKeyRow => ({
    ...row,
    wrapped_key: row.wrapped_key && new Uint8Array(row.wrapped_key),
  });

  function insert(
    userId: string,
    keyHash: string,
    rotatedFrom: string | null,
    sealed: SealedKey | undefined,
  ): UserKeyRow {
    // Postgres refuses a duplicate primary key with an error, not a hash_taken result.
    if (sealed && keys.some((k) => k.id === sealed.id)) throw new Error("duplicate key id");
    const row: UserKeyRow = {
      id: sealed?.id ?? crypto.randomUUID(),
      user_id: userId,
      key_hash: keyHash,
      fingerprint: keyHash.slice(0, 8),
      rotated_from: rotatedFrom,
      revoked_at: null,
      last_used_at: null,
      wrapped_key: sealed ? new Uint8Array(sealed.wrappedKey) : null,
      created_at: new Date(),
    };
    keys.push(row);
    return row;
  }

  return {
    async issue(userId, keyHash, sealed) {
      if (active(userId)) return { status: "has_active" };
      if (keys.some((k) => k.key_hash === keyHash)) return { status: "hash_taken" };
      return { status: "issued", key: copy(insert(userId, keyHash, null, sealed)) };
    },
    async findActiveByUser(userId) {
      const key = active(userId);
      return key ? copy(key) : null;
    },
    async findByUserAndHash(userId, keyHash) {
      const key = keys.find((k) => k.user_id === userId && k.key_hash === keyHash);
      return key ? copy(key) : null;
    },
    async findOwnedById(userId, id) {
      const key = keys.find((k) => k.user_id === userId && k.id === id);
      return key ? copy(key) : null;
    },
    async findByHash(keyHash) {
      const key = keys.find((k) => k.key_hash === keyHash);
      return key ? copy(key) : null;
    },
    async listByUser(userId) {
      return keys
        .filter((k) => k.user_id === userId)
        .reverse()
        .map(copy);
    },
    async revokeActive(userId) {
      const key = active(userId);
      if (key) key.revoked_at = new Date();
      for (const k of keys) if (k.user_id === userId) k.wrapped_key = null;
      return key ? { status: "revoked", key: copy(key) } : { status: "no_active" };
    },
    async rotate(userId, nextHash, sealed) {
      const previous = active(userId);
      if (!previous) return { status: "no_active" };
      if (keys.some((k) => k.key_hash === nextHash)) return { status: "hash_taken" };
      previous.revoked_at = new Date();
      return {
        status: "rotated",
        key: copy(insert(userId, nextHash, previous.id, sealed)),
        previous: copy(previous),
      };
    },
    async markUsed(id) {
      const key = keys.find((k) => k.id === id);
      if (
        key &&
        (!key.last_used_at || Date.now() - key.last_used_at.getTime() > MARK_USED_INTERVAL_MS)
      ) {
        key.last_used_at = new Date();
      }
    },
  };
}
