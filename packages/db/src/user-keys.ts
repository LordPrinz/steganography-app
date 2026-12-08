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

/**
 * A key's envelope (ADR 12), sealed by the caller for the row id it names: the id is part of the
 * associated data, so the caller picks it before the row exists.
 */
export interface SealedKey {
  id: string;
  wrappedKey: Uint8Array;
}

/**
 * Keys are stored as SHA-256 hex, plus an envelope the caller seals; callers hash the raw key before
 * every call and never get a key back that they did not seal.
 */
export interface UserKeyRepository {
  issue(userId: string, keyHash: string, sealed?: SealedKey): Promise<IssueKeyResult>;
  findActiveByUser(userId: string): Promise<UserKeyRow | null>;
  /** Owner-scoped lookup by hash, active or revoked: another user's key is never found. */
  findByUserAndHash(userId: string, keyHash: string): Promise<UserKeyRow | null>;
  /** Owner-scoped lookup by id (a key version): another user's key is never found. */
  findOwnedById(userId: string, id: string): Promise<UserKeyRow | null>;
  /**
   * Lookup by hash across all users, any status. `key_hash` is unique, so there is at most one row. For decoding
   * with a key someone else issued, which the caller proves by presenting it.
   */
  findByHash(keyHash: string): Promise<UserKeyRow | null>;
  /** Every key version of the user, newest first. */
  listByUser(userId: string): Promise<UserKeyRow[]>;
  /**
   * Revokes the user's active key and wipes the envelope of every key the user ever had, so no image of
   * the account can be decoded through the app any more (ADR 12). The wipe happens even with no active key.
   */
  revokeActive(userId: string): Promise<RevokeKeyResult>;
  /**
   * Revokes the user's active key and issues `nextHash` in its place, atomically. The previous key keeps
   * its envelope, so images placed with it stay readable.
   */
  rotate(userId: string, nextHash: string, sealed?: SealedKey): Promise<RotateKeyResult>;
  /** Updates `last_used_at` at most once a minute, so verifying a key does not write on every request. */
  markUsed(id: string): Promise<void>;
}

/** Bun returns bytea as a Buffer; callers and the in-memory fake see a plain Uint8Array. */
function toRow(row: UserKeyRow): UserKeyRow {
  return { ...row, wrapped_key: row.wrapped_key && new Uint8Array(row.wrapped_key) };
}

export function createUserKeyRepository(sql: SQL): UserKeyRepository {
  // Every write path takes the same user-row lock, so issue, rotate and revoke serialise per user.
  // FOR NO KEY UPDATE conflicts with itself but not with the FOR KEY SHARE that inserting a user_keys
  // row takes on the user.
  const lockUser = (tx: SQL, userId: string) =>
    tx`SELECT 1 FROM users WHERE id = ${userId} FOR NO KEY UPDATE`;

  return {
    issue(userId, keyHash, sealed) {
      return sql.begin(async (tx): Promise<IssueKeyResult> => {
        await lockUser(tx, userId);
        const [active] = await tx<{ id: string }[]>`
          SELECT id FROM user_keys WHERE user_id = ${userId} AND revoked_at IS NULL
        `;
        if (active) return { status: "has_active" };
        const [key] = await tx<UserKeyRow[]>`
          INSERT INTO user_keys (id, user_id, key_hash, wrapped_key)
          VALUES (${sealed?.id ?? crypto.randomUUID()}, ${userId}, ${keyHash}, ${sealed?.wrappedKey ?? null})
          ON CONFLICT DO NOTHING
          RETURNING *
        `;
        return key ? { status: "issued", key: toRow(key) } : { status: "hash_taken" };
      });
    },

    async findActiveByUser(userId) {
      const [key] = await sql<UserKeyRow[]>`
        SELECT * FROM user_keys WHERE user_id = ${userId} AND revoked_at IS NULL
      `;
      return key ? toRow(key) : null;
    },

    async findByUserAndHash(userId, keyHash) {
      const [key] = await sql<UserKeyRow[]>`
        SELECT * FROM user_keys WHERE user_id = ${userId} AND key_hash = ${keyHash}
      `;
      return key ? toRow(key) : null;
    },

    async findOwnedById(userId, id) {
      const [key] = await sql<UserKeyRow[]>`
        SELECT * FROM user_keys WHERE user_id = ${userId} AND id = ${id}
      `;
      return key ? toRow(key) : null;
    },

    async findByHash(keyHash) {
      const [key] = await sql<UserKeyRow[]>`SELECT * FROM user_keys WHERE key_hash = ${keyHash}`;
      return key ? toRow(key) : null;
    },

    async listByUser(userId) {
      const rows = await sql<UserKeyRow[]>`
        SELECT * FROM user_keys WHERE user_id = ${userId} ORDER BY created_at DESC, id DESC
      `;
      return rows.map(toRow);
    },

    revokeActive(userId) {
      return sql.begin(async (tx): Promise<RevokeKeyResult> => {
        await lockUser(tx, userId);
        const [key] = await tx<UserKeyRow[]>`
          UPDATE user_keys SET revoked_at = now(), wrapped_key = NULL
          WHERE user_id = ${userId} AND revoked_at IS NULL
          RETURNING *
        `;
        await tx`
          UPDATE user_keys SET wrapped_key = NULL
          WHERE user_id = ${userId} AND wrapped_key IS NOT NULL
        `;
        return key ? { status: "revoked", key: toRow(key) } : { status: "no_active" };
      });
    },

    rotate(userId, nextHash, sealed) {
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
            INSERT INTO user_keys (id, user_id, key_hash, rotated_from, wrapped_key)
            VALUES (${sealed?.id ?? crypto.randomUUID()}, ${userId}, ${nextHash}, ${previous.id},
                    ${sealed?.wrappedKey ?? null})
            ON CONFLICT DO NOTHING
            RETURNING *
          `;
          // A duplicate hash must not leave the user without a key: undo the revoke.
          if (!key) throw new HashTakenError();
          return { status: "rotated", key: toRow(key), previous: toRow(previous) };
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
