# 13. Recipes for sharing one image

- **Status:** accepted
- **Date:** 2026-12-10
- **Supersedes:** the #119 amendment of [ADR 12](0012-per-image-placement-keys.md) (sharing with the key and the receipt)

## Context

After #119 the owner shared an image by handing over the raw `sk_` key and the encode's receipt. The receipt
holds no secret, so the reader had to type both. The key opens every image the owner ever hid with it, so
sharing one image gave away all of them, and the owner could not stop it without revoking everything.

Issue #122 asks for the reverse: the account key stays with its owner, and what the owner shares opens one image
and is the only thing the reader types.

A true public/private key pair does not fit here. The placement permutation needs a secret that both sides
know. If what the reader holds is enough to decode, it is a secret, even if it opens only one image. ADR 12
already derives such a secret: the image key, HKDF of the account key and the per-image salt.

## Decision

**Recipe**

- A recipe is `rp_` and the base64url of `version (1) || keyId (16) || salt (16) || imageKey (32)`, 65 bytes and
  90 characters in all. `encodeRecipe` and `decodeRecipe` live in `@stego/contracts` (`receipt.ts`), next to the
  receipt, whose first 33 bytes it shares. Only the canonical encoding parses.
- The image key is `deriveImageKey(accountKey, salt)` from ADR 12, unchanged. HKDF cannot be run backwards, so a
  recipe does not reveal the account key, and another salt gives an unrelated key. Holding a recipe opens its
  own image and nothing else.

**Getting a recipe**

- `GET /api/v1/images/:id/recipe` answers `{ recipe }` with `Cache-Control: no-store` for the owner's image that
  records a placement. The API opens the version the image row names (it must be the caller's), derives the
  image key and encodes the recipe. Nothing is written: the recipe is not in Postgres, Redis or the logs, and
  asking for one does not change `last_used_at`. The route has its own per-user rate limit (60 an hour), since
  each call opens an envelope.
- The recipe comes from the image's own row only, not from a copy with the same bytes: the owner asks for it on
  the stego image the encode produced. An image without a placement is `404 no_recipe`, another user's image `404 image_not_found`, and a revoked
  chain `403 key_revoked`.
- The encode result shows a "Show recipe" button. The web client fetches the recipe only when it is clicked and
  keeps it in component state, never in the query cache (as ADR 10 does for the raw key).

**Decoding with a recipe**

- `DecodeRequest` takes `recipe`. The contract refuses a recipe sent together with a receipt or a typed key.
- The caller's own placement wins, as before: the image row, then a copy with the same bytes, then a receipt.
  Only when none is found does the API read the recipe.
- `KeyService.openVersion(keyId)` opens the envelope of a version whoever owns it, without marking it used. An
  unknown id, or a legacy version with no envelope that is still active, is `key_invalid`. A version a revoke
  wiped, or a legacy version that was rotated away, is `key_revoked`.
- The API derives the expected image key from the opened version and the recipe's salt and compares it with
  the recipe's image key using `timingSafeEqual`. A mismatch is `key_invalid` and queues nothing. So a recipe
  cannot be forged from a receipt, and a real image key moved to another salt or version does not open
  anything.
- On a match the worker gets the image key through the Redis handoff, sealed and with a TTL, as for any
  account-key decode. The recipe text itself is never written. `last_used_at` of the version is
  written only after the operation is queued, so a refused recipe never shows on the owner's key page.
- The image stays owner-scoped. The reader decodes their own upload of the shared image.

**Typed key**

- The cross-user typed-key path from #119 is removed. A typed `sk_` on decode is again the caller's own key
  (`verifyUserKey`, ADR 10), on the legacy path only. `KeyService.checkIssuedKey` and
  `UserKeyRepository.findByHash` are gone; `findById` replaces the latter.
- The decode form has no key field. It has one optional "Recipe" field. An older receipt pasted there is still
  sent as `receipt`, for the owner's own image the app did not store.

## Consequences

- Sharing one image no longer exposes the others. The reader types one value.
- Rotation and revocation work as in ADR 12. A retired version still opens its recipes. A revoke wipes the
  envelopes, and every recipe of the account answers `key_revoked` (#59 still holds).
- A recipe cannot be withdrawn on its own. Only a revoke stops it, and a revoke stops every image of the
  account.
- Whoever has a recipe can still decode its image outside the app: the image key and the salt are all the
  keyed engine needs. Revoking only stops decodes through the app, as it did for the shared key before.
- A user whose images were hidden with a typed legacy key can no longer decode them from the web form, which
  no longer has a key field. The API still accepts the key.
- `key_revoked` against `key_invalid` for a recipe tells whether a version id was ever issued. Version ids are
  random UUIDs. Outside the owner's own account they appear only in receipts and recipes the owner handed out,
  so this reveals nothing new.

## Alternatives considered

- **Recipe as a pointer (version and salt) plus a MAC.** It would also stop forgery, but the recipe would need
  the server to mean anything. Carrying the image key itself keeps the recipe a real key for its image, and the
  server checks it the same way.
- **X25519 between accounts.** A real key pair per user, with placements derived from ECDH. The reader would type
  nothing, but it needs a user directory, new key material and a migration. Rejected for now. It can come
  later as a separate way to share.
- **Store the recipe with the operation.** It would make a database leak reveal image keys, which ADR 12 rules
  out. Rejected: the recipe is derived on request.
