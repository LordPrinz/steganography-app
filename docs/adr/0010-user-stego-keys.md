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
  to guess and a slow hash would add cost without adding safety. The hash is only used to check a
  presented key: that it is the user's active key (encode) or any issued, unrevoked key (decode).
- Table `user_keys`: `id`, `user_id` (cascade on user delete), `key_hash` (unique, must be 64 hex
  characters), `fingerprint` (generated, first 8 hex characters of the hash, shown in the UI),
  `rotated_from` (previous key), `revoked_at`, `last_used_at`, `created_at`.
- A partial unique index on `user_id WHERE revoked_at IS NULL` allows one active key per user.
  `issue`, `rotate` and `revokeActive` each run in a transaction that first locks the user row
  (`FOR NO KEY UPDATE`), so they serialise per user. Rotation revokes the old key and inserts the new
  one. Revoked rows stay, so `rotated_from` keeps the history and the API can tell a revoked key from
  an unknown one.
- `@stego/db` exposes `createUserKeyRepository(sql)`: `issue`, `findActiveByUser`,
  `findByUserAndHash(userId, keyHash)` (owner-scoped), `findByHash(keyHash)` (any owner, for decoding),
  `revokeActive`, `rotate`, `markUsed` (writes at most once a minute). Writes return discriminated results, as `RefreshTokenRepository.rotate` does:
  `issue` gives `issued | has_active | hash_taken`, `rotate` gives `rotated | no_active | hash_taken`,
  `revokeActive` gives `revoked | no_active`. Hashing stays with the caller, as for refresh tokens.

**Delivery (#56)**

- `POST /api/v1/keys` issues the first key (409 `key_exists` when one is active), `POST /api/v1/keys/rotate`
  replaces it (404 when there is none), `DELETE /api/v1/keys/active` revokes it (204, 404 when none) and
  `GET /api/v1/keys/active` returns `{fingerprint, createdAt, lastUsedAt}`. Only issue and rotate return the
  raw key, once, with `Cache-Control: no-store`. Sign-up does not issue a key; the user asks for it.
- If the response carrying a new key is lost, the key is unusable to everyone, and the user rotates. The
  service retries once when a generated hash is already stored.
- `POST /api/v1/keys/verify` takes `{key}` and answers 204 for the active key, 400 `key_invalid` (malformed or
  unknown) or 403 `key_revoked`. It needs a session and the app's Origin, never echoes the key and has its own
  per-user rate limit (30 per 10 minutes). The sign-in form uses it so a mistyped key shows up at once, not on
  the first encode. It runs `checkUserKey`, which does not touch `last_used_at`: a check at sign-in is not use
  of the key, and the field should keep meaning "last encode or decode".
- Issue, rotate and revoke share a per-user rate limit (20 per hour). `verifyUserKey(userId, rawKey)` in
  `apps/api/src/modules/keys/service.ts` is what encode (#57) calls; it answers `key_invalid` for a
  malformed or unknown key and `key_revoked` for a revoked one, and updates `last_used_at` on success.
  `checkUserKey` gives the same verdict without that update. Decode calls `checkIssuedKey(rawKey)`, which
  gives the same verdicts for a key of any user without writing, and `markUsed(keyId)` once the image
  and method checks have passed.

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

- The user sends the key with each keyed encode and decode request. An encode needs the user's own
  **active** key: the API hashes it and looks it up with `findByUserAndHash` for the authenticated user.
  A decode needs the key the message was hidden with, which may be someone else's: the owner of an image
  can hand the key to another person so they can read it. The API looks the hash up with `findByHash`
  across all users and accepts any issued key that is not revoked, whoever owns it (amended 2026-12-07;
  first version required the caller's own key for decoding too). Both paths reject a revoked key with
  `key_revoked`, because issue #59 requires that a revoked key never reveals content, and an unknown or
  malformed one with `key_invalid`. On decode, `key_revoked` tells the caller only that the key they
  already hold was issued and then revoked; it names no owner, and a caller cannot guess a 256-bit key to
  probe with.
- The raw key goes to the worker only through Redis under `op:{operationId}:key`, next to
  `op:{operationId}:message` (`packages/kv/src/handoff.ts`), with the same short TTL as the message. The
  worker or API deletes it when the job reaches a terminal state. It is never written to Postgres
  (`jobs` and `operations` rows, `params` included, hold only ids), logs or error messages.
- The key is sealed with AES-256-GCM before it is written (ADR 3, #97), with the Redis key name as associated
  data, so a Redis dump shows no key.
- Redis holds a secret now, so it must be protected like the database: a password and TLS outside
  local development. ADR 3 notes that AOF persistence can keep values past their TTL; the key is
  therefore as exposed as the message is, and Redis persistence settings must be reviewed with that in
  mind.

## Consequences

- A lost key cannot be recovered: the server has only its hash. Messages hidden with it can no longer
  be read; the UI has to say so when it shows the key.
- Rotation is a deliberate cutoff. Decoding needs an unrevoked key, so images encoded with an old key can
  no longer be decoded through the app after rotation or revocation, even if the user still has the old
  key. The images are not touched; the app just refuses to reveal them. Users who want to keep access
  must re-encode before rotating. Revoked hashes stay in the table so the API can tell `key_revoked`
  from `key_invalid`.
- The database leak case: the hashes cannot be turned back into keys, so stored images stay unreadable
  to the attacker.
- No oracle for message existence: a frame error from a wrong placement looks the same as a clean
  image with no message. The distinct `key_revoked` and `key_invalid` errors are checked before any
  decoding and depend only on the key the caller presents, not on the image, so they do not reveal
  whether an image holds a message or who owns it.
- `last_used_at` counts decodes by anyone holding the key, not only by its owner, so the key page's
  "Last used" can show a decode by someone the owner gave the key to. It is written only once the
  request passed every check, so a refused request does not touch it.

## Engine mapping (#57)

`keyed(method, key)` is in `packages/stego-engine/src/keyed/keyed.ts` and uses the construction above
unchanged. `createMethod(selection, key?)` builds it for a request.

- **Positions.** Frame bit `i` is stored in slot `perm[i]`, where `perm` is a permutation of
  `0..capacityBits-1`. The shuffle is a forward Fisher-Yates that stops early: step `i` draws `r` below
  `capacity - i` and takes the value at index `i + r`. Swaps are kept in a sparse map, so computing
  `perm[0..n-1]` costs `n` draws and `O(n)` memory, whatever the capacity (LSB on a 4096 x 4096 image
  has about 50 million slots). The first `n` entries do not depend on how many are drawn, so reading a
  frame header first and the rest later sees the same positions. Draws use the HMAC stream with
  rejection sampling as specified. Python `hmac`/`hashlib` reproduced the test vector (key `0x00..0x1f`,
  method id 1, capacity 1000: `445, 591, 749, 718, 664, 541, 745, 767`), and the unit test pins it.
- **Embedding.** The inner method can only write a prefix of its bits, and the highest of `n` random slots
  is close to the capacity. Embedding that prefix would rewrite nearly the whole image for a short message
  (first version: Koch-Zhao 42.7 dB plain became 34.7 dB keyed). So a method may report `slotBlocks`: slot
  `i` owns the `size` x `size` pixel block at column `i % columns`, row `i / columns` of a block grid, and no
  other slot reads or writes those pixels. Koch-Zhao reports 8 x 8 blocks and DWT-QIM `2^level` blocks (the
  pixels of one coefficient of any band at that level; the Haar steps, the luma to RGB rounding and the
  clamping retries are all per block, so blocks do not interact). `keyed` copies the block of frame bit `k`
  into block `k` of a small gathered image, lets the inner method embed the frame as an ordinary prefix
  there, and copies each block back into a copy of the original. The rest of the image stays byte for byte
  the same, and unchosen slots are never embedded, so a saturated block elsewhere cannot make DWT-QIM
  or Koch-Zhao fail. A chosen block that cannot hold its bit still fails: both methods raise
  `CoverUnsuitableError` (Koch-Zhao from the native `embed-failed` status), which the worker reports as the
  final job error `cover_unsuitable`. `extract(n)` gathers the same blocks and reads a prefix, which also
  avoids the transform
  of the whole image. LSB has no such blocks (several slots share a pixel), so it keeps the older path: read
  the inner bits up to the highest chosen slot, overwrite the chosen ones and write the prefix back; this
  changes no unchosen bit, so its PSNR is unaffected. A method without `slotBlocks` falls back to that path.
  Measured on a 512 x 512 gradient with a 64-character message (PSNR in dB):

  | Method                         | Plain | Keyed, whole prefix (first version) | Keyed, payload blocks |
  | ------------------------------ | ----- | ----------------------------------- | --------------------- |
  | Koch-Zhao                      | 42.68 | 34.7                                | 42.68                 |
  | DWT-QIM (LL, level 1, step 24) | 57.37 | 43.0                                | 57.68                 |
  | LSB (1 bit per channel)        | 85.48 | about 85.5                          | 86.16                 |

  Keyed PSNR is a little higher than plain for DWT and LSB because the frame bits land on slots that already
  held the right value about half the time. The tests also check that the changed 8 x 8 blocks of Koch-Zhao
  number at most the frame bits.
- **Errors.** `InvalidKeyError` for a key that is not a 32-byte `Uint8Array` (its message holds no key
  material). `RangeError` when a bit count is above `capacityBits`, as in the method contract. The API
  answers `key_invalid` (400) or `key_revoked` (403) before the engine sees a key, and the worker maps an
  engine error on a key to `invalid_params`.
- **Order of wrappers.** `keyed` goes innermost, directly over the raw method, and error correction on
  top: `withErrorCorrection(keyed(method, key), code)`. The coded bits are then the ones that are
  shuffled, so one damaged region (a JPEG block, a resized area) lands in many codewords, each with a
  few errors, instead of many errors in one. It also keeps `errorCorrectionOf(method).inner` equal to the
  keyed raw channel, so the lab's channel BER still measures what the method read. `createMethod` builds
  it this way.
- **Layered images (ADR 9).** Each layer is keyed on its own. The seed contains the method id, so two
  layers with the same key use unrelated permutations.
- **Wrong key, no key.** The frame is read from other slots, so `reveal` reports `no-message` or
  `corrupted`, as for a clean image. A keyed image read without a key fails the same way.
- **Cost.** Bun 1.4.4 on the development machine. LSB on 2048 x 2048, 1 bit per channel: 1 KB hide 3 ms plain, 22 ms
  keyed; reveal 0 ms plain, 20 ms keyed; 64 KB hide 2 ms plain, 88 ms keyed, reveal 1 ms plain, 33 ms keyed (HMAC
  stream and sparse map). Koch-Zhao and DWT-QIM keyed work scales with the frame, not the image. Worst case,
  `"auto"` decode of a 4096 x 4096 image with a short message, the three methods one after another: plain
  316 ms (LSB 0, Koch-Zhao 0, DWT-QIM 316 for the whole-image transform); keyed about 79 ms (LSB 79,
  Koch-Zhao 0, DWT-QIM 0), 36 ms for LSB on an image with no keyed message. Hiding a short message at 4096 x 4096:
  Koch-Zhao 2 ms plain, 6 ms keyed; DWT-QIM 571 ms plain, 1 ms keyed; LSB 5 ms plain, 82 ms keyed.
- **Transport.** `encode` and `decode` requests take an optional `key`. The API checks it with
  `verifyUserKey` (encode, owner-scoped) or `checkIssuedKey` (decode, any owner), puts the 32 bytes into
  Redis under `op:{id}:key` with the message TTL, and stores only `keyed: true` in `operations.params`. `MessageHandoff.deleteMessage` drops the message and the key
  together, when the job ends for good or was never created. The worker reads the key with
  `JobContext.key()` (`key_expired`, not retried, when it is gone), and builds every method of the job with
  it, including each method that `"auto"` tries. A decode that sets `keyed` needs the key even when the image
  has no keyed message; the result is then a normal "nothing found".
- **Out of scope.** Lab experiments take no key, so they measure the unkeyed methods; keyed placement does
  not change how data survives JPEG, resizing or blur, only where it sits. The key is not part of the image,
  so the user must say whether a decode is keyed.

## Web client (#54)

- **Where the key lives.** The browser keeps the key in a React context (`KeyProvider`, backed by a small
  in-memory store in `apps/web/src/lib/key-store.ts`) and nowhere else: not `localStorage`, not
  `sessionStorage`, not a cookie, not the TanStack Query cache. A reload or a closed tab forgets it, and so does
  signing out. The cost is that the user types the key again after a reload; the gain is that no script or
  extension reading web storage, and no other tab, can find it. The key page and the sign-in form fill the
  store, and the encode and decode forms start from it. The encode form has a "Hide with my key" checkbox,
  on by default when a key is remembered; unticked, the message is hidden without a key. The decode form
  takes any key, so a user can paste one someone else gave them.
- **Sign-in.** The key field is optional. After a successful login the form calls `/keys/verify`. A bad key
  does not undo the sign-in: the user stays signed in, sees why the key failed and can fix it or continue
  without one.
- **Key page.** `/key` shows the fingerprint, creation time and last use, and creates, rotates and revokes
  with a confirmation that repeats the cutoff above. The raw key is held in component state only while the
  one-time panel is open; the mutation functions return nothing, so it never enters the mutation or query cache.
  The panel stays until the user confirms they saved the key, and the tab warns before closing while it is open.
