import { z } from "zod";

/** Bytes of the per-image salt (ADR 12); the engine's `PLACEMENT_SALT_BYTES`. */
export const PLACEMENT_SALT_BYTES = 16;
const RECEIPT_VERSION = 1;
const RECEIPT_PREFIX = "rc_";
/** version byte, key version id (uuid), salt. */
const RECEIPT_BYTES = 1 + 16 + PLACEMENT_SALT_BYTES;

/** base64url of 16 bytes, unpadded and canonical (the last character carries 2 bits). */
export const PlacementSalt = z.string().regex(/^[A-Za-z0-9_-]{21}[AQgw]$/);

/**
 * Which key version and salt placed an image's frame (ADR 12). Not secret: it is stored in
 * `operations.params` and on the stego image, and without the owner's key it is worth nothing.
 */
export const Placement = z.object({ keyId: z.uuid(), salt: PlacementSalt });
export type Placement = z.infer<typeof Placement>;

/**
 * An encode's receipt: `rc_` and the base64url of version 1, the key version id and the salt, 33 bytes.
 * Decode takes it to find an image's placement when the image is not one the app stored. The version byte
 * leaves room for later formats (payload encryption, sharing).
 */
export const Receipt = z.string().regex(/^rc_[A-Za-z0-9_-]{44}$/);
export type Receipt = z.infer<typeof Receipt>;

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

function fromBase64Url(text: string): Uint8Array | null {
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export const encodeSalt = toBase64Url;

/** The 16 salt bytes, or null when `salt` is not a canonical encoding of 16 bytes. */
export function decodeSalt(salt: string): Uint8Array | null {
  if (!PlacementSalt.safeParse(salt).success) return null;
  const bytes = fromBase64Url(salt);
  return bytes?.length === PLACEMENT_SALT_BYTES && toBase64Url(bytes) === salt ? bytes : null;
}

const hexOf = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export function encodeReceipt({ keyId, salt }: Placement): Receipt {
  const bytes = new Uint8Array(RECEIPT_BYTES);
  bytes[0] = RECEIPT_VERSION;
  const hex = keyId.replaceAll("-", "");
  for (let i = 0; i < 16; i++) bytes[1 + i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const saltBytes = decodeSalt(salt);
  if (!saltBytes) throw new RangeError("Not a placement salt");
  bytes.set(saltBytes, 17);
  return RECEIPT_PREFIX + toBase64Url(bytes);
}

/** The placement a receipt names, or null for anything else: malformed, or a version this build does not know. */
export function decodeReceipt(receipt: string): Placement | null {
  if (!Receipt.safeParse(receipt).success) return null;
  const bytes = fromBase64Url(receipt.slice(RECEIPT_PREFIX.length));
  if (bytes?.length !== RECEIPT_BYTES || bytes[0] !== RECEIPT_VERSION) return null;
  const hex = hexOf(bytes.subarray(1, 17));
  const keyId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  const placement = Placement.safeParse({ keyId, salt: toBase64Url(bytes.subarray(17)) });
  return placement.success ? placement.data : null;
}
