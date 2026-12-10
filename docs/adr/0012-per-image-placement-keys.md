# 12. Per-image placement keys and a server-side key envelope

- **Status:** accepted
- **Date:** 2026-12-06
- **Supersedes in part:** [ADR 10](0010-user-stego-keys.md) (transport of the key, and what rotation and revocation do)
- **Amendment superseded by:** [ADR 13](0013-recipes-for-sharing-one-image.md) (sharing goes through a recipe, not the key)

## Context

ADR 10 seeds the placement permutation with the user's key and the method id. Two images of the same size
hidden with the same method therefore carry their frame bits in the same slots. Someone holding several stego
images of one user can line them up and look at the same positions in each.

The server also keeps only a hash of the key. The user has to type the key for every encode and decode, and a
user who loses it can never read their own images again.

Issue #114 asks for two things: positions that depend on the pair (user, image), and a key the API can recover
after sign-in, so the author can always decode their own image without typing the key. Only the key's owner may
be able to decode.

## Decision

**Key envelope**

- `user_keys.wrapped_key` (bytea, 60 bytes) holds the raw 32-byte key sealed with AES-256-GCM under
  `KEY_ENCRYPTION_KEY` (the KEK): `iv (12) || ciphertext (32) || tag (16)`. The associated data is
  `user_keys:{userId}:{keyId}`, so an envelope copied to another user's row or to another version does not open.
- The KEK is 32 random bytes in base64, validated like `HANDOFF_ENCRYPTION_KEY` and required to differ from it.
  It is in the API's environment only. The worker never sees a user key, so it does not get the KEK. In
  production the KEK lives in `/opt/stego/api.env`, which only the API container reads.
- `issue` and `rotate` pick the row id first (it is part of the associated data), seal the key and insert both.
  The response with the raw key is unchanged, so the user can still export the key and use the legacy path.
- AES-GCM is shared with the Redis handoff through `createAead` in `@stego/kv` (`aead.ts`); `cipher.ts` is a thin
  text wrapper over it.
- The id of a `user_keys` row is the key version. No version column is added.
- `KeyService.resolveAccountKey(userId, keyId?)` opens the active version, or the named one, and marks it used.
  Another user's version and an unknown id are both `key_invalid`, and a version whose envelope was wiped is
  `key_revoked`. An envelope that does not open (the KEK changed) is a server error, not the caller's.
- Rows issued before this change have no envelope (`wrapped_key IS NULL`). They keep working when typed in.
  `GET /keys` marks them `sealed: false`, and rotating gives the user a sealed key.

**Image key**

- `deriveImageKey(userKey, salt)` in `packages/stego-engine/src/keyed/derive.ts` is HKDF-SHA-256 (RFC 5869)
  with input keying material = the 32-byte user key, an empty extract salt and
  `info = "stego-app/image-key/v1" || salt`, giving 32 bytes. The salt is 16 random bytes per image. HKDF is
  written on `Bun.CryptoHasher` HMAC so the engine stays free of I/O and Node APIs; the test compares it with
  `node:crypto.hkdfSync` and pins a vector computed with Python `hmac`/`hashlib`:
  user key `0x00..0x1f`, salt `0xa0..0xaf` gives `4cf35d8605c5dca0d3871d071fdcf6fa1febbd2719937c26c7ced49bedf66528`.
- The image key goes into the existing `keyed(method, key)` as its key. `keyed`, its construction and its test
  vector do not change, and neither does the frame format.
- Different salts give unrelated permutations. Two independent placements of a short frame share only the slots
  chance gives them: a 64-byte message is a 608-bit frame, and on 196 608 LSB slots (256 x 256, 1 bit per channel)
  two placements share about 608² / 196 608 ≈ 1.9 slots instead of all 608. Exact disjointness is not possible
  with independent random placements, and nothing depends on it.

**Where the salt lives**

- Encode with no typed key, when the user has an active sealed key: the API draws the salt before queuing,
  derives the image key and hands only the image key to the worker through `putKey`. The worker never sees the
  user key. `operations.params` records `keyed: true` and `placement: { keyId, salt }` (salt in base64url).
  Neither is secret. A retried job reads the same params, so it hides at the same positions.
- The worker stores the placement on the new `stego` image row: `images.placement_salt` (16 bytes) and
  `images.placement_key_id` (references `user_keys`, `ON DELETE SET NULL`). A partial index on
  `(user_id, sha256, created_at DESC) WHERE placement_salt IS NOT NULL` serves lookups by content.
- The encode result carries a receipt: `rc_` and the base64url of `version (1) || keyId (16) || salt (16)`,
  33 bytes. It is not secret either: without the owner's key it opens nothing. The version byte leaves room for
  later formats.

**Decode**

The API looks for the placement in this order:

1. the image's own row (`placement_salt`, `placement_key_id`);
2. the user's newest image with the same SHA-256 that has a placement (the same bytes uploaded again as an original);
3. the request's `receipt`.

When one is found, the API opens the named version for the caller, derives the image key and hands it to the
worker; the worker logic is unchanged. Another user's key id or receipt is `key_invalid`, the same as a made-up
one, and nothing is queued, unless the caller also types the key of that version (see "Sharing with the key and
the receipt" below). A recorded placement wins over a typed key. When none is found, the decode runs as
before: with the typed legacy key if there is one, otherwise unkeyed. An image with nothing to find gives the
same "nothing found" as a clean image, so there is no oracle.

**Rotation and revocation**

- **Rotate** retires the active version (it gets `revoked_at`, as before) but keeps its envelope. Images placed
  with an older version still decode, because their placement names that version. The typed legacy path still
  accepts only the active key.
- **Revoke** (`DELETE /keys/active`) is the hard cutoff. It revokes the active key and wipes the envelope of every
  version of the user in the same transaction. After it, every placement and every receipt of the account
  answers `key_revoked` (403), and the legacy path refuses the revoked key as before. A new key can be issued
  afterwards; it does not bring old images back.
- `GET /keys` lists the versions with `status` (`active`, `retired`, `revoked`) and `sealed`, never key material.

**Defaults and legacy**

- Encode without `key`: an active sealed key places the frame with the image key; a user with no key or only a
  legacy key gets an unkeyed encode, as before. `createOperationService({ requireAccountKey: true })` turns that
  second case into `409 key_required`. It is off by default and can be switched on later as a separate decision.
- A typed `key` (`sk_...`) is the ADR 10 path, unchanged: the raw key, no salt, active key only. Images encoded
  before this change have no placement and decode exactly as before.
- Lab experiments take no key, as in ADR 10.

## Amendment (#119, 2026-12-08): sharing with the key and the receipt

> Superseded by [ADR 13](0013-recipes-for-sharing-one-image.md): the owner shares a recipe for one image, and a
> typed key on decode is again the caller's own. The text below records what #119 did.

The context above asks that only the key's owner can decode. Issue #119 reverses that: whoever holds a key should
be able to read what was hidden with it. The owner shares by handing over the raw `sk_` key and the encode's
receipt; nothing changes in the image, the receipt or the envelope.

- `UserKeyRepository.findByHash(hash)` looks a key up across all users (`key_hash` is unique).
  `KeyService.checkIssuedKey(rawKey)` uses it without writing and answers `key_invalid` (malformed or unknown),
  `key_revoked` (a version whose envelope a revoke wiped, or a legacy key no longer active) or the key's id and
  status (`active` or `retired`).
- Decode with a typed key checks it this way before looking at the image. When the placement (from the image
  row, a copy, or the receipt) names the version the typed key belongs to, the API derives the image key from the
  typed key and the salt, without opening any envelope. Any other placement still needs the caller's own version,
  as above. With no placement, the typed key is the legacy path, and only a key still active reveals (ADR 10).
- The image stays owner-scoped: the caller decodes their own upload of the shared image. `last_used_at` of the
  key is written only after the image and method checks pass, so the owner's key page can show a use by someone
  they gave the key to, but never a refused request.
- Rotation and revocation mean the same for everyone holding the key: a retired version still opens its images,
  a revoke wipes the envelopes and the shared key answers `key_revoked`. #59 still holds.
- Encode takes `keyed`: `false` hides without any key, `true` requires the account key (`409 key_required` when
  there is none), left out keeps the default above. `keyed: false` with a typed key is refused by the contract,
  and with `requireAccountKey` on it is `key_required`. The web form shows a "Hide with my key" checkbox instead
  of a key field: ticked uses the account key, unticked sends `keyed: false`, and it is disabled when the user
  has no sealed active key.
- `key_revoked` against `key_invalid` now tells a caller whether a key they hold was ever issued. Finding a key
  to try means guessing 256 random bits, so this reveals nothing in practice, and the answer never names an
  owner or an image.

## Consequences

- The author decodes their own images without typing anything, as long as they are signed in and have not revoked.
- A database leak alone still reveals no key: the envelopes are ciphertext. A leak of the database **and** the KEK
  reveals every user's key and so every placement. The KEK must be treated like a root secret: kept out of the
  repository, readable by the API container only, and backed up separately from the database. Losing it makes every
  envelope unreadable, which has the same effect as revoking every user.
- Changing the KEK needs a re-wrap of all envelopes; there is no rotation tool yet.
- Rotation no longer cuts off old images, which reverses the ADR 10 consequence. A user who wants a cutoff revokes.
- ADR 10 required that a revoked key never reveals content (#59). That still holds: after a revoke nothing decodes.
- The salt and key id sit in `operations.params`, `operations.result` (inside the receipt) and on the image row.
  They are not secrets and they are owner-scoped like every other row.
- One more secret to deploy: `KEY_ENCRYPTION_KEY` in `.env` for development and `/opt/stego/api.env` in
  production (see `docs/deployment.md`). The API refuses to start without it.

## Alternatives considered

- **Salt only in the image (embedded header).** It would change the frame format and give a reader a fixed,
  findable marker. Rejected.
- **Seed with the image's hash.** The stego image's hash is not known before embedding, and any re-encode changes
  it. Rejected.
- **Revoke only the active version.** Older versions would stay readable after a "revoke", which is not what users
  expect from that button. Rejected in favour of wiping the whole chain.
- **Give the worker the KEK and the user key.** It would widen what a worker compromise exposes for no gain; the
  worker needs only the image key. Rejected.

## Out of scope

Payload encryption (an AES-GCM key derived from the image key with another HKDF label), sharing one image without
the user key (wrapping the image key under a passphrase with argon2id and the KEK; sharing the whole key is the
amendment above) and adaptive embedding by texture. The receipt's version byte and the separate HKDF label leave room for them.
