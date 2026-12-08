import { createAead, isAeadKey } from "./aead.ts";

/**
 * AES-256-GCM for the values API and worker leave in Redis (ADR 3), on top of `createAead`. The
 * associated data is the Redis key name, so a stolen or swapped value does not open under another
 * name. Stored form: base64url(iv || ciphertext || tag).
 */
export interface HandoffCipher {
  seal(plaintext: string, aad: string): Promise<string>;
  /** Null for anything that does not open: wrong key, wrong AAD, tampered or malformed value. */
  open(stored: string, aad: string): Promise<string | null>;
}

/** See `isAeadKey`: strict base64 of 32 bytes that are not all the same. */
export const isHandoffKey = isAeadKey;

export const HANDOFF_KEY_MESSAGE =
  "HANDOFF_ENCRYPTION_KEY must be 32 bytes in base64; generate one with `openssl rand -base64 32`";

export function createHandoffCipher(base64Key: string): HandoffCipher {
  const aead = createAead(base64Key, HANDOFF_KEY_MESSAGE);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  return {
    async seal(plaintext, aad) {
      const sealed = await aead.seal(encoder.encode(plaintext), aad);
      return Buffer.from(sealed).toString("base64url");
    },
    async open(stored, aad) {
      const plain = await aead.open(new Uint8Array(Buffer.from(stored, "base64url")), aad);
      return plain && decoder.decode(plain);
    },
  };
}
