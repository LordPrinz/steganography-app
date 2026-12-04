import { z } from "zod";

/** A freshly issued key. `key` is the only time the raw key leaves the server. */
export const IssuedKey = z.object({
  key: z.string().regex(/^sk_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/),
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
