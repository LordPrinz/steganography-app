/**
 * AES-256-GCM for the values API and worker leave in Redis (ADR 3). Each value gets its own random
 * 12-byte IV, and the associated data binds it to where it was written, so a stolen or swapped value
 * does not open under another key name. Stored form: base64url(iv || ciphertext || tag).
 */
export interface HandoffCipher {
  seal(plaintext: string, aad: string): Promise<string>;
  /** Null for anything that does not open: wrong key, wrong AAD, tampered or malformed value. */
  open(stored: string, aad: string): Promise<string | null>;
}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * True for the strict base64 encoding of exactly 32 bytes, e.g. the output of `openssl rand -base64 32`.
 * A key of 32 identical bytes (all zeros, a repeated character) is a placeholder, not a key, and is refused.
 */
export function isHandoffKey(value: string): boolean {
  const bytes = Buffer.from(value, "base64");
  return (
    bytes.length === KEY_BYTES &&
    bytes.toString("base64") === value &&
    bytes.some((byte) => byte !== bytes[0])
  );
}

export const HANDOFF_KEY_MESSAGE =
  "HANDOFF_ENCRYPTION_KEY must be 32 bytes in base64; generate one with `openssl rand -base64 32`";

export function createHandoffCipher(base64Key: string): HandoffCipher {
  if (!isHandoffKey(base64Key)) throw new RangeError(HANDOFF_KEY_MESSAGE);
  const key = crypto.subtle.importKey(
    "raw",
    Buffer.from(base64Key, "base64"),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
  const encoder = new TextEncoder();

  return {
    async seal(plaintext, aad) {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: encoder.encode(aad) },
        await key,
        encoder.encode(plaintext),
      );
      return Buffer.concat([iv, new Uint8Array(sealed)]).toString("base64url");
    },
    async open(stored, aad) {
      const bytes = Buffer.from(stored, "base64url");
      if (bytes.length < IV_BYTES + TAG_BYTES) return null;
      try {
        const plain = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: bytes.subarray(0, IV_BYTES), additionalData: encoder.encode(aad) },
          await key,
          bytes.subarray(IV_BYTES),
        );
        return new TextDecoder().decode(plain);
      } catch {
        return null;
      }
    },
  };
}
