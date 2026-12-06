import { AEAD_OVERHEAD_BYTES, createAead } from "@stego/kv";
import { KEY_BYTES } from "./generate.ts";

export const KEY_ENCRYPTION_KEY_MESSAGE =
  "KEY_ENCRYPTION_KEY must be 32 bytes in base64, other than HANDOFF_ENCRYPTION_KEY; generate one with `openssl rand -base64 32`";

/** Bytes of a sealed user key: what `user_keys.wrapped_key` holds. */
export const WRAPPED_KEY_BYTES = KEY_BYTES + AEAD_OVERHEAD_BYTES;

/**
 * Seals users' keys under the API's key encryption key (ADR 12), so the API can derive an image key for
 * the owner after sign-in. The associated data names the row, `user_keys:{userId}:{keyId}`: an envelope
 * copied to another user's or another version's row does not open.
 */
export interface KeyEnvelope {
  wrap(userId: string, keyId: string, key: Uint8Array): Promise<Uint8Array>;
  /** Null when the envelope does not open: another row's, tampered, or sealed under another KEK. */
  unwrap(userId: string, keyId: string, wrapped: Uint8Array): Promise<Uint8Array | null>;
}

const aad = (userId: string, keyId: string) => `user_keys:${userId}:${keyId}`;

export function createKeyEnvelope(base64Kek: string): KeyEnvelope {
  const aead = createAead(base64Kek, KEY_ENCRYPTION_KEY_MESSAGE);
  return {
    wrap: (userId, keyId, key) => aead.seal(key, aad(userId, keyId)),
    async unwrap(userId, keyId, wrapped) {
      const key = await aead.open(wrapped, aad(userId, keyId));
      return key?.length === KEY_BYTES ? key : null;
    },
  };
}
