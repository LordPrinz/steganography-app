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

/** `version || keyId || salt`, the first 33 bytes of a receipt and of a recipe. */
function placementBytes(version: number, { keyId, salt }: Placement, extra = 0): Uint8Array {
  const bytes = new Uint8Array(RECEIPT_BYTES + extra);
  bytes[0] = version;
  const hex = keyId.replaceAll("-", "");
  for (let i = 0; i < 16; i++) bytes[1 + i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const saltBytes = decodeSalt(salt);
  if (!saltBytes) throw new RangeError("Not a placement salt");
  bytes.set(saltBytes, 17);
  return bytes;
}

function placementOf(bytes: Uint8Array): Placement | null {
  const hex = hexOf(bytes.subarray(1, 17));
  const keyId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  const placement = Placement.safeParse({
    keyId,
    salt: toBase64Url(bytes.subarray(17, RECEIPT_BYTES)),
  });
  return placement.success ? placement.data : null;
}

export function encodeReceipt(placement: Placement): Receipt {
  return RECEIPT_PREFIX + toBase64Url(placementBytes(RECEIPT_VERSION, placement));
}

/** The placement a receipt names, or null for anything else: malformed, or a version this build does not know. */
export function decodeReceipt(receipt: string): Placement | null {
  if (!Receipt.safeParse(receipt).success) return null;
  const bytes = fromBase64Url(receipt.slice(RECEIPT_PREFIX.length));
  if (bytes?.length !== RECEIPT_BYTES || bytes[0] !== RECEIPT_VERSION) return null;
  return placementOf(bytes);
}

/** Bytes of an image key (ADR 12): HKDF-SHA-256 of the account key and the placement salt. */
export const IMAGE_KEY_BYTES = 32;
const RECIPE_VERSION = 1;
const RECIPE_PREFIX = "rp_";
/** version byte, key version id (uuid), salt, image key. */
const RECIPE_BYTES = RECEIPT_BYTES + IMAGE_KEY_BYTES;

/**
 * A recipe (ADR 13): `rp_` and the base64url of version 1, the key version id, the salt and the image key,
 * 65 bytes. It is a secret, but only for one image: the image key cannot be turned back into the account key,
 * and another salt gives an unrelated key. The owner hands it over instead of the account key.
 */
// 65 bytes are 87 base64url characters; the last carries 4 bits, so it is one of 16.
export const Recipe = z.string().regex(/^rp_[A-Za-z0-9_-]{86}[AEIMQUYcgkosw048]$/);
export type Recipe = z.infer<typeof Recipe>;

export interface SharedPlacement {
  placement: Placement;
  imageKey: Uint8Array;
}

export function encodeRecipe({ placement, imageKey }: SharedPlacement): Recipe {
  if (imageKey.length !== IMAGE_KEY_BYTES) throw new RangeError("Not an image key");
  const bytes = placementBytes(RECIPE_VERSION, placement, IMAGE_KEY_BYTES);
  bytes.set(imageKey, RECEIPT_BYTES);
  return RECIPE_PREFIX + toBase64Url(bytes);
}

/** The placement and image key a recipe carries, or null when it is malformed or of an unknown version. */
export function decodeRecipe(recipe: string): SharedPlacement | null {
  if (!Recipe.safeParse(recipe).success) return null;
  const text = recipe.slice(RECIPE_PREFIX.length);
  const bytes = fromBase64Url(text);
  if (bytes?.length !== RECIPE_BYTES || bytes[0] !== RECIPE_VERSION) return null;
  if (toBase64Url(bytes) !== text) return null;
  const placement = placementOf(bytes);
  return placement && { placement, imageKey: bytes.slice(RECEIPT_BYTES) };
}

/** `GET /images/:id/recipe`: the recipe of the user's image hidden with the account key (ADR 13). */
export const ImageRecipe = z.object({ recipe: Recipe });
export type ImageRecipe = z.infer<typeof ImageRecipe>;
