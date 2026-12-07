import { InvalidKeyError, KEY_BYTES } from "./keyed.ts";

/** Bytes of the per-image salt that `deriveImageKey` mixes into the user's key (ADR 12). */
export const PLACEMENT_SALT_BYTES = 16;
const INFO = new TextEncoder().encode("stego-app/image-key/v1");
const ZERO_SALT = new Uint8Array(32);

const hmac = (key: Uint8Array, ...parts: Uint8Array[]) => {
  const hasher = new Bun.CryptoHasher("sha256", key);
  for (const part of parts) hasher.update(part);
  return hasher.digest();
};

/**
 * The placement key of one image: HKDF-SHA-256 (RFC 5869) with input keying material `userKey`, an
 * empty extract salt and info `"stego-app/image-key/v1" || salt`, 32 bytes of output. Its result is the
 * `key` given to `keyed()`, so two images of one user, each with its own salt, get unrelated permutations.
 *
 * Throws `InvalidKeyError` for a user key that is not 32 bytes and `RangeError` for a salt that is not
 * 16 bytes. Neither message holds key material.
 */
export function deriveImageKey(userKey: Uint8Array, salt: Uint8Array): Uint8Array {
  if (!(userKey instanceof Uint8Array) || userKey.length !== KEY_BYTES) throw new InvalidKeyError();
  if (!(salt instanceof Uint8Array) || salt.length !== PLACEMENT_SALT_BYTES) {
    throw new RangeError(`A placement salt must be a Uint8Array of ${PLACEMENT_SALT_BYTES} bytes`);
  }
  // Extract: an absent salt is HashLen zero bytes. Expand: 32 bytes is one block, T(1).
  const prk = hmac(ZERO_SALT, userKey);
  return new Uint8Array(hmac(prk, INFO, salt, Uint8Array.of(1)));
}
