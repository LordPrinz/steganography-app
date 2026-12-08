// Row types mirroring migrations/*.sql — update both together.
// Bun.SQL returns columns as-is, so fields use the database's snake_case names.

export type ImageKind = "original" | "stego" | "variant";
export type OperationType = "encode" | "decode" | "experiment";
export type StegoMethod = "lsb" | "dct-koch-zhao" | "dwt-qim";
export type JobStatus = "queued" | "running" | "succeeded" | "failed";

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  created_at: Date;
}

export interface RefreshTokenRow {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  replaced_by: string | null;
  created_at: Date;
}

export interface ImageRow {
  id: string;
  user_id: string;
  kind: ImageKind;
  storage_key: string;
  format: string;
  width: number;
  height: number;
  size_bytes: number;
  sha256: string;
  /** Set for a `variant` (deleted after it), null for every other kind. */
  expires_at: Date | null;
  /** 16-byte salt of the image key that placed the frame (ADR 12); null for any other image. */
  placement_salt: Uint8Array | null;
  /** The key version (`user_keys.id`) whose key the salt was mixed into. */
  placement_key_id: string | null;
  created_at: Date;
}

export interface OperationRow {
  id: string;
  user_id: string;
  type: OperationType;
  method: StegoMethod | null;
  source_image_id: string | null;
  result_image_id: string | null;
  status: JobStatus;
  params: Record<string, unknown>;
  result: Record<string, unknown> | null;
  created_at: Date;
}

export interface JobRow {
  id: string;
  operation_id: string;
  status: JobStatus;
  attempts: number;
  error: string | null;
  /** Index of the layer a layered job failed on, or null. */
  failure_layer: number | null;
  run_after: Date;
  locked_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
}

export interface UserKeyRow {
  id: string;
  user_id: string;
  /** SHA-256 of the raw key, lowercase hex. The raw key is never stored. */
  key_hash: string;
  /** First 8 hex characters of `key_hash`, safe to show. */
  fingerprint: string;
  rotated_from: string | null;
  /** Null while the key is the user's active one. */
  revoked_at: Date | null;
  last_used_at: Date | null;
  /**
   * The raw key sealed under the API's key encryption key (ADR 12). Null for a key issued before
   * envelopes and for every key of a user who revoked. Never leaves the API.
   */
  wrapped_key: Uint8Array | null;
  created_at: Date;
}
