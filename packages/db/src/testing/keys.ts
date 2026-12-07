import type { UserKeyRow } from "../types.ts";
import type { UserKeyRepository } from "../user-keys.ts";

const MARK_USED_INTERVAL_MS = 60_000;

/** In-process user key repository for tests; same semantics as the Postgres one (without the FK to users). */
export function createMemoryUserKeyRepository(): UserKeyRepository {
  const keys: UserKeyRow[] = [];
  const active = (userId: string) => keys.find((k) => k.user_id === userId && !k.revoked_at);

  function insert(userId: string, keyHash: string, rotatedFrom: string | null): UserKeyRow {
    const row: UserKeyRow = {
      id: crypto.randomUUID(),
      user_id: userId,
      key_hash: keyHash,
      fingerprint: keyHash.slice(0, 8),
      rotated_from: rotatedFrom,
      revoked_at: null,
      last_used_at: null,
      created_at: new Date(),
    };
    keys.push(row);
    return row;
  }

  return {
    async issue(userId, keyHash) {
      if (active(userId)) return { status: "has_active" };
      if (keys.some((k) => k.key_hash === keyHash)) return { status: "hash_taken" };
      return { status: "issued", key: { ...insert(userId, keyHash, null) } };
    },
    async findActiveByUser(userId) {
      const key = active(userId);
      return key ? { ...key } : null;
    },
    async findByUserAndHash(userId, keyHash) {
      const key = keys.find((k) => k.user_id === userId && k.key_hash === keyHash);
      return key ? { ...key } : null;
    },
    async findByHash(keyHash) {
      const key = keys.find((k) => k.key_hash === keyHash);
      return key ? { ...key } : null;
    },
    async revokeActive(userId) {
      const key = active(userId);
      if (!key) return { status: "no_active" };
      key.revoked_at = new Date();
      return { status: "revoked", key: { ...key } };
    },
    async rotate(userId, nextHash) {
      const previous = active(userId);
      if (!previous) return { status: "no_active" };
      if (keys.some((k) => k.key_hash === nextHash)) return { status: "hash_taken" };
      previous.revoked_at = new Date();
      return {
        status: "rotated",
        key: { ...insert(userId, nextHash, previous.id) },
        previous: { ...previous },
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
