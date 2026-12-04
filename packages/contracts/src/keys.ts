import { z } from "zod";

/** The key as a user presents it: `sk_` and the base64url of 32 bytes (canonical last character). */
export const RawKey = z.string().regex(/^sk_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);
export type RawKey = z.infer<typeof RawKey>;

/** A freshly issued key. `key` is the only time the raw key leaves the server. */
export const IssuedKey = z.object({
  key: RawKey,
  fingerprint: z.string().regex(/^[0-9a-f]{8}$/),
  createdAt: z.iso.datetime(),
});
export type IssuedKey = z.infer<typeof IssuedKey>;

/** What the API says about the active key. It never carries key material. */
export const KeyStatus = z.object({
  fingerprint: z.string().regex(/^[0-9a-f]{8}$/),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
});
export type KeyStatus = z.infer<typeof KeyStatus>;

/** Error codes for a presented key that is not the caller's active key (ADR 10). */
export const KeyErrorCode = z.enum(["key_invalid", "key_revoked"]);
export type KeyErrorCode = z.infer<typeof KeyErrorCode>;

/**
 * Body of `POST /keys/verify`. The key is only length-bounded here: a malformed key is answered with
 * `key_invalid`, the same as an unknown one, so the route never reveals which check it failed.
 */
export const KeyVerifyRequest = z.strictObject({ key: z.string().max(256) });
export type KeyVerifyRequest = z.infer<typeof KeyVerifyRequest>;
