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
  `issue`, `rotate` and `revokeActive` each run in a transaction that first locks the user row
  (`FOR NO KEY UPDATE`), so they serialise per user. Rotation revokes the old key and inserts the new
  one. Revoked rows stay, so `rotated_from` keeps the history and the API can tell a revoked key from
  an unknown one.
- `@stego/db` exposes `createUserKeyRepository(sql)`: `issue`, `findActiveByUser`,
  `findByUserAndHash(userId, keyHash)` (owner-scoped), `revokeActive`, `rotate`, `markUsed` (writes
  at most once a minute). Writes return discriminated results, as `RefreshTokenRepository.rotate` does:
  `issue` gives `issued | has_active | hash_taken`, `rotate` gives `rotated | no_active | hash_taken`,
  `revokeActive` gives `revoked | no_active`. Hashing stays with the caller, as for refresh tokens.

**Delivery (#56)**

- `POST /api/v1/keys` issues the first key (409 `key_exists` when one is active), `POST /api/v1/keys/rotate`
  replaces it (404 when there is none), `DELETE /api/v1/keys/active` revokes it (204, 404 when none) and
  `GET /api/v1/keys/active` returns `{fingerprint, createdAt, lastUsedAt}`. Only issue and rotate return the
  raw key, once, with `Cache-Control: no-store`. Sign-up does not issue a key; the user asks for it.
- If the response carrying a new key is lost, the key is unusable to everyone, and the user rotates. The
  service retries once when a generated hash is already stored.
- Issue, rotate and revoke share a per-user rate limit (20 per hour). `verifyUserKey(userId, rawKey)` in
  `apps/api/src/modules/keys/service.ts` is what encode and decode (#57) call; it answers `key_invalid` for a
  malformed or unknown key and `key_revoked` for a revoked one, and updates `last_used_at` on success.

**Key placement (#57)**

- `keyed(method, key)` wraps a `ConfiguredMethod` like the error-correcting wrapper in ADR 6. It
  applies a pseudo-random permutation to the method's bit slots, so frame bits land at key-dependent
  positions. The permutation is fully specified, so it can be reimplemented and tested:
  - seed = HMAC-SHA-256(key = the raw 32 key bytes, msg = `"stego-app/placement/v1"` followed by the
    method id as one byte);
  - stream = concatenated blocks HMAC-SHA-256(seed, u64 big-endian counter), counter starting at 0;
    each 4 bytes of the stream, read big-endian, are one u32 draw;
  - Fisher-Yates over the slot indices, drawing an index below `n` by rejection sampling: take the next
    u32 and discard it when it is `>= floor(2^32 / n) * n`, otherwise use it modulo `n`. This keeps the
    draws unbiased.
    Issue #57 must include a fixed test vector (key, method id, slot count, resulting permutation) so
    any change to this construction fails a test.
- The codec and its interface (ADR 5) do not change, and `capacityBits` stays the same. A wrong key
  reads the frame from other slots, so the result is a frame error, never someone else's content. As
  in ADR 6, the wrapper is a parameter of the configured method, not recorded in the image.
- The permutation is not encryption. It hides where the bits are, not what they say; a frame read
  from the right slots is still plain. Encrypting the payload is out of scope here.

**Transport (#56, #57)**

- The user sends the key with each encode and each decode request. Both need the user's **active**
  key, because issue #59 requires that a revoked key never reveals content. The API hashes the key and
  looks it up with `findByUserAndHash` for the authenticated user. A revoked key is rejected with
  `key_revoked`, an unknown one with `key_invalid`. Both answers go only to the authenticated owner and
  are about that owner's own keys, so they say nothing about other users.
- The raw key goes to the worker only through Redis under `op:{operationId}:key`, next to
  `op:{operationId}:message` (`packages/kv/src/handoff.ts`), with the same short TTL as the message. The
  worker or API deletes it when the job reaches a terminal state. It is never written to Postgres
  (`jobs` and `operations` rows, `params` included, hold only ids), logs or error messages.
- Redis holds a secret now, so it must be protected like the database: a password and TLS outside
  local development. ADR 3 notes that AOF persistence can keep values past their TTL; the key is
  therefore as exposed as the message is, and Redis persistence settings must be reviewed with that in
  mind.

## Consequences

- A lost key cannot be recovered: the server has only its hash. Messages hidden with it can no longer
  be read; the UI has to say so when it shows the key.
- Rotation is a deliberate cutoff. Decoding needs the active key, so images encoded with an old key can
  no longer be decoded through the app after rotation or revocation, even if the user still has the old
  key. The images are not touched; the app just refuses to reveal them. Users who want to keep access
  must re-encode before rotating. Revoked hashes stay in the table so the API can tell `key_revoked`
  from `key_invalid`.
- The database leak case: the hashes cannot be turned back into keys, so stored images stay unreadable
  to the attacker.
- No oracle for message existence: a frame error from a wrong placement looks the same as a clean
  image with no message. The distinct `key_revoked` and `key_invalid` errors are checked before any
  decoding and concern only the caller's own keys, so they do not reveal whether an image holds a
  message or who owns it.
