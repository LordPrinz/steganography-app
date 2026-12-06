const KEY_PREFIX = "sk_";
export const KEY_BYTES = 32;
/** base64url of 32 bytes without padding. */
const ENCODED_LENGTH = 43;

export interface GeneratedKey {
  /** `sk_` + base64url of 32 random bytes. Shown to the user once, never stored. */
  raw: string;
  /** SHA-256 of the 32 bytes, lowercase hex: what the database keeps (ADR 10). */
  hash: string;
}

const sha256Hex = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

export function generateKey(): GeneratedKey {
  const bytes = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  return { raw: KEY_PREFIX + Buffer.from(bytes).toString("base64url"), hash: sha256Hex(bytes) };
}

/** The 32 key bytes of a presented key, or null when it is not a well-formed key. */
export function decodeKey(raw: string): Uint8Array | null {
  if (!raw.startsWith(KEY_PREFIX) || raw.length !== KEY_PREFIX.length + ENCODED_LENGTH) return null;
  const encoded = raw.slice(KEY_PREFIX.length);
  const bytes = Buffer.from(encoded, "base64url");
  // Buffer decoding is lenient; the round trip rejects padding, stray characters and non-canonical tails.
  if (bytes.length !== KEY_BYTES || bytes.toString("base64url") !== encoded) return null;
  return new Uint8Array(bytes);
}

/** The storage hash of a presented key, or null when it is not a well-formed key. */
export function hashKey(raw: string): string | null {
  const bytes = decodeKey(raw);
  return bytes && sha256Hex(bytes);
}
