/**
 * AES-256-GCM over bytes, shared by the Redis handoff (ADR 3) and the API's key envelope (ADR 12). Each
 * value gets its own random 12-byte IV, and the associated data binds it to where it is stored, so a
 * value copied to another place does not open. Sealed form: iv || ciphertext || tag.
 */
export interface Aead {
  seal(plaintext: Uint8Array, aad: string): Promise<Uint8Array>;
  /** Null for anything that does not open: wrong key, wrong AAD, tampered or malformed value. */
  open(sealed: Uint8Array, aad: string): Promise<Uint8Array | null>;
}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Bytes a sealed value has on top of its plaintext. */
export const AEAD_OVERHEAD_BYTES = IV_BYTES + TAG_BYTES;

/**
 * True for the strict base64 encoding of exactly 32 bytes, e.g. the output of `openssl rand -base64 32`.
 * A key of 32 identical bytes (all zeros, a repeated character) is a placeholder, not a key, and is refused.
 */
export function isAeadKey(value: string): boolean {
  const bytes = Buffer.from(value, "base64");
  return (
    bytes.length === KEY_BYTES &&
    bytes.toString("base64") === value &&
    bytes.some((byte) => byte !== bytes[0])
  );
}

/** Throws `RangeError` with `invalidKeyMessage` when `base64Key` is not an `isAeadKey` key. */
export function createAead(base64Key: string, invalidKeyMessage: string): Aead {
  if (!isAeadKey(base64Key)) throw new RangeError(invalidKeyMessage);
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
        plaintext,
      );
      const out = new Uint8Array(IV_BYTES + sealed.byteLength);
      out.set(iv);
      out.set(new Uint8Array(sealed), IV_BYTES);
      return out;
    },
    async open(sealed, aad) {
      if (sealed.length < IV_BYTES + TAG_BYTES) return null;
      try {
        const plain = await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: sealed.subarray(0, IV_BYTES),
            additionalData: encoder.encode(aad),
          },
          await key,
          sealed.subarray(IV_BYTES),
        );
        return new Uint8Array(plain);
      } catch {
        return null;
      }
    },
  };
}
