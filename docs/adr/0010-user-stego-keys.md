# 10. User steganography keys

- **Status:** accepted
- **Date:** 2026-12-04

## Context

Issue #55 asks for a schema for login data and user keys, with passwords stored only as salted
hashes. Issues #56 (key management API) and #57 (keyed embedding) build on it. Without a key, anyone
who knows the method and its parameters can read a hidden message, because the engine writes the
frame at fixed positions. A per-user secret key that decides where the bits go closes that gap.

Four things need a decision: how the key is created and stored, what the table looks like, how the
key changes embedding, and how it travels to the worker.

## Decision

**Credentials**

- `users.password_hash` holds an argon2id hash from `Bun.password`; the salt and parameters are inside
  the hash string. There is no plaintext password column and none is added. A `CHECK` on the
  `$argon2` prefix is not added, because the repository tests use placeholder hashes.

**Key and storage**

- A key is 32 bytes from `crypto.getRandomValues`, shown to the user once as `sk_` followed by
  base64url. The server keeps only `key_hash`, the SHA-256 of the raw 32 bytes in lowercase hex.
- A fast hash is enough here, unlike for passwords: the key has 256 random bits, so there is nothing
  to guess and a slow hash would add cost without adding safety. The hash is only used to check that
  a presented key is the user's active key.
- Table `user_keys`: `id`, `user_id` (cascade on user delete), `key_hash` (unique, must be 64 hex
  characters), `fingerprint` (generated, first 8 hex characters of the hash, shown in the UI),
  `rotated_from` (previous key), `revoked_at`, `last_used_at`, `created_at`.
- A partial unique index on `user_id WHERE revoked_at IS NULL` allows one active key per user.
  Rotation revokes the old key and inserts the new one in a transaction that first locks the user row.
  Revoked rows stay, so `rotated_from` keeps the history.
- `@stego/db` exposes `createUserKeyRepository(sql)`: `issue`, `findActiveByUser`, `findByHash`,
  `revokeActive`, `rotate`, `markUsed`. Hashing stays with the caller, as for refresh tokens.

**Key placement (#57)**

- `keyed(method, key)` wraps a `ConfiguredMethod` like the error-correcting wrapper in ADR 6. It
  applies a pseudo-random permutation to the method's bit slots, so frame bits land at key-dependent
  positions. The seed is HMAC-SHA-256 of the key under a fixed domain-separation label
  (for example `stego/keyed-slots/v1`) and the method id. A deterministic PRNG seeded from it drives a
  Fisher-Yates shuffle, so the same key always gives the same permutation.
- The codec and its interface (ADR 5) do not change, and `capacityBits` stays the same. A wrong key
  reads the frame from other slots, so the result is a frame error, never someone else's content. As
  in ADR 6, the wrapper is a parameter of the configured method, not recorded in the image.
- The permutation is not encryption. It hides where the bits are, not what they say; a frame read
  from the right slots is still plain. Encrypting the payload is out of scope here.

**Transport (#56, #57)**

- The user sends the key with each encode or decode request. The API hashes it, compares it with the
  hash of the user's active key, and rejects the request when they differ.
- The raw key goes to the worker only through Redis with a TTL, the same way as the hidden message
  (ADR 3). It is never written to Postgres (`operations.params` included), logs or error messages.

## Consequences

- A lost key cannot be recovered: the server has only its hash. Messages hidden with it can no longer
  be read; the UI has to say so when it shows the key.
- Rotation does not touch existing images. After it, decoding them needs the old key, which the user
  must have kept. Revoked hashes stay in the table, so the API can tell "revoked key" from "unknown
  key".
- The database leak case: the hashes cannot be turned back into keys, so stored images stay unreadable
  to the attacker.
- A wrong or missing key and a clean image give the same answer, which avoids an oracle for whether a
  message exists.
