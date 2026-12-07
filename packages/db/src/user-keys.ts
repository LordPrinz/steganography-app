import type { SQL } from "bun";
import type { UserKeyRow } from "./types.ts";

export type IssueKeyResult =
  | { status: "issued"; key: UserKeyRow }
  /** The user already has an active key; rotate or revoke it first. */
  | { status: "has_active" }
  /** Another key already stores this hash. */
  | { status: "hash_taken" };

export type RotateKeyResult =
  | { status: "rotated"; key: UserKeyRow; previous: UserKeyRow }
  | { status: "no_active" }
  /** Another key already stores this hash; the active key is untouched. */
  | { status: "hash_taken" };

export type RevokeKeyResult = { status: "revoked"; key: UserKeyRow } | { status: "no_active" };

/** Keys are stored only as SHA-256 hex; callers hash the raw key before every call. */
export interface UserKeyRepository {
  issue(userId: string, keyHash: string): Promise<IssueKeyResult>;
  findActiveByUser(userId: string): Promise<UserKeyRow | null>;
  /** Owner-scoped lookup by hash, active or revoked: another user's key is never found. */
  findByUserAndHash(userId: string, keyHash: string): Promise<UserKeyRow | null>;
  /** Lookup by hash across all users, active or revoked: `key_hash` is unique, so there is at most one row. */
  findByHash(keyHash: string): Promise<UserKeyRow | null>;
  revokeActive(userId: string): Promise<RevokeKeyResult>;
  /** Revokes the user's active key and issues `nextHash` in its place, atomically. */
  rotate(userId: string, nextHash: string): Promise<RotateKeyResult>;
  /** Updates `last_used_at` at most once a minute, so verifying a key does not write on every request. */
  markUsed(id: string): Promise<void>;
}

export function createUserKeyRepository(sql: SQL): UserKeyRepository {
  // Every write path takes the same user-row lock, so issue, rotate and revoke serialise per user.
  // FOR NO KEY UPDATE conflicts with itself but not with the FOR KEY SHARE that inserting a user_keys
  // row takes on the user.
  const lockUser = (tx: SQL, userId: string) =>
    tx`SELECT 1 FROM users WHERE id = ${userId} FOR NO KEY UPDATE`;

  return {
    issue(userId, keyHash) {
      return sql.begin(async (tx): Promise<IssueKeyResult> => {
        await lockUser(tx, userId);
        const [active] = await tx<{ id: string }[]>`
          SELECT id FROM user_keys WHERE user_id = ${userId} AND revoked_at IS NULL
        `;
        if (active) return { status: "has_active" };
        const [key] = await tx<UserKeyRow[]>`
          INSERT INTO user_keys (user_id, key_hash) VALUES (${userId}, ${keyHash})
          ON CONFLICT DO NOTHING
          RETURNING *
        `;
        return key ? { status: "issued", key } : { status: "hash_taken" };
      });
    },

    async findActiveByUser(userId) {
      const [key] = await sql<UserKeyRow[]>`
        SELECT * FROM user_keys WHERE user_id = ${userId} AND revoked_at IS NULL
      `;
      return key ?? null;
    },

    async findByUserAndHash(userId, keyHash) {
      const [key] = await sql<UserKeyRow[]>`
        SELECT * FROM user_keys WHERE user_id = ${userId} AND key_hash = ${keyHash}
      `;
      return key ?? null;
    },

    async findByHash(keyHash) {
      const [key] = await sql<UserKeyRow[]>`SELECT * FROM user_keys WHERE key_hash = ${keyHash}`;
      return key ?? null;
    },

    revokeActive(userId) {
      return sql.begin(async (tx): Promise<RevokeKeyResult> => {
        await lockUser(tx, userId);
        const [key] = await tx<UserKeyRow[]>`
          UPDATE user_keys SET revoked_at = now()
          WHERE user_id = ${userId} AND revoked_at IS NULL
          RETURNING *
        `;
        return key ? { status: "revoked", key } : { status: "no_active" };
      });
    },

    rotate(userId, nextHash) {
      return sql
        .begin(async (tx): Promise<RotateKeyResult> => {
          await lockUser(tx, userId);
          const [previous] = await tx<UserKeyRow[]>`
            UPDATE user_keys SET revoked_at = now()
            WHERE user_id = ${userId} AND revoked_at IS NULL
            RETURNING *
          `;
          if (!previous) return { status: "no_active" };
          const [key] = await tx<UserKeyRow[]>`
            INSERT INTO user_keys (user_id, key_hash, rotated_from)
            VALUES (${userId}, ${nextHash}, ${previous.id})
            ON CONFLICT DO NOTHING
            RETURNING *
          `;
          // A duplicate hash must not leave the user without a key: undo the revoke.
          if (!key) throw new HashTakenError();
          return { status: "rotated", key, previous };
        })
        .catch((error) => {
          if (error instanceof HashTakenError) return { status: "hash_taken" };
          throw error;
        });
    },

    async markUsed(id) {
      await sql`
        UPDATE user_keys SET last_used_at = now()
        WHERE id = ${id} AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')
      `;
    },
  };
}

class HashTakenError extends Error {}
