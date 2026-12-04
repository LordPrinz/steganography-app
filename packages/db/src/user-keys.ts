import type { SQL } from "bun";
import type { UserKeyRow } from "./types.ts";

/** Keys are stored only as SHA-256 hex; callers hash the raw key before every call. */
export interface UserKeyRepository {
  /** Returns null when the user already has an active key or the hash is already stored. */
  issue(userId: string, keyHash: string): Promise<UserKeyRow | null>;
  findActiveByUser(userId: string): Promise<UserKeyRow | null>;
  /** Finds a key by its hash, active or revoked. */
  findByHash(keyHash: string): Promise<UserKeyRow | null>;
  /** Revokes the user's active key. Returns false when there was none. */
  revokeActive(userId: string): Promise<boolean>;
  /**
   * Revokes the user's active key and issues `nextHash` in its place, atomically. Returns null when
   * the user has no active key or the hash is already stored (nothing changes then).
   */
  rotate(userId: string, nextHash: string): Promise<UserKeyRow | null>;
  markUsed(id: string): Promise<void>;
}

export function createUserKeyRepository(sql: SQL): UserKeyRepository {
  return {
    async issue(userId, keyHash) {
      const [key] = await sql<UserKeyRow[]>`
        INSERT INTO user_keys (user_id, key_hash) VALUES (${userId}, ${keyHash})
        ON CONFLICT DO NOTHING
        RETURNING *
      `;
      return key ?? null;
    },

    async findActiveByUser(userId) {
      const [key] = await sql<UserKeyRow[]>`
        SELECT * FROM user_keys WHERE user_id = ${userId} AND revoked_at IS NULL
      `;
      return key ?? null;
    },

    async findByHash(keyHash) {
      const [key] = await sql<UserKeyRow[]>`SELECT * FROM user_keys WHERE key_hash = ${keyHash}`;
      return key ?? null;
    },

    async revokeActive(userId) {
      const revoked = await sql<{ id: string }[]>`
        UPDATE user_keys SET revoked_at = now()
        WHERE user_id = ${userId} AND revoked_at IS NULL
        RETURNING id
      `;
      return revoked.length > 0;
    },

    rotate(userId, nextHash) {
      return sql
        .begin(async (tx): Promise<UserKeyRow | null> => {
          // Serialises rotations per user; the partial unique index would otherwise make a concurrent
          // one fail instead of wait.
          await tx`SELECT 1 FROM users WHERE id = ${userId} FOR UPDATE`;
          const [old] = await tx<{ id: string }[]>`
          UPDATE user_keys SET revoked_at = now()
          WHERE user_id = ${userId} AND revoked_at IS NULL
          RETURNING id
        `;
          if (!old) return null;
          const [next] = await tx<UserKeyRow[]>`
          INSERT INTO user_keys (user_id, key_hash, rotated_from)
          VALUES (${userId}, ${nextHash}, ${old.id})
          ON CONFLICT DO NOTHING
          RETURNING *
        `;
          // A duplicate hash must not leave the user without a key: undo the revoke.
          if (!next) throw new RollbackError();
          return next;
        })
        .catch((error) => {
          if (error instanceof RollbackError) return null;
          throw error;
        });
    },

    async markUsed(id) {
      await sql`UPDATE user_keys SET last_used_at = now() WHERE id = ${id}`;
    },
  };
}

class RollbackError extends Error {}
