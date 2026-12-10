# Security review (ST-25)

The security baseline in [DESIGN.md](DESIGN.md) is checked by `apps/api/src/security.test.ts`. It attacks the
whole API with two users and raw requests, on the in-memory fakes always, on Postgres with `TEST_DATABASE_URL`
and on Redis with `TEST_REDIS_URL` (CI sets both). The per-module suites keep their focused tests.

## What is covered

| Criterion                  | Test group                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IDOR on every resource     | `IDOR`: images, operations, experiments, keys, forged cursors, malformed ids, cached views, revealed messages, and a 401 on every protected route                                                                                                                                                                                                                                                                                                             |
| Upload abuse               | `upload abuse`: non-image types, polyglot tails, headers that lie about their size (PNG, JPEG, WebP) and a genuine over-cap PNG, each refused as `invalid_image` by the pixel cap, 10 MiB and body caps, bad multipart, hostile file names                                                                                                                                                                                                                    |
| Token tampering            | `token tampering`: edited payload or signature, `alg` none and others, wrong secret, raw secret as key, expiry, wrong claim types, refresh token misuse, cookie attributes, no internals in a 500                                                                                                                                                                                                                                                             |
| CSRF                       | `CSRF`: every state-changing route against eleven wrong or missing Origins, with proof that nothing changed                                                                                                                                                                                                                                                                                                                                                   |
| Rate limits trigger        | `rate limits trigger`: register, login (IP, per e-mail and IP, and per account), refresh, upload, encode, decode, experiment, key verify and change, and the trusted client IP                                                                                                                                                                                                                                                                                |
| Logged-out token           | `logout and denylist`: a captured access token is refused on every route after logout; the entry lives as long as the token                                                                                                                                                                                                                                                                                                                                   |
| Reuse revokes access       | `refresh token reuse revokes access tokens`: every access token of the user (also from other sessions) is refused on every route after reuse, other users are not, the marker holds an id and a second with a TTL, and with the store down the refresh tokens are still revoked while access tokens fail open                                                                                                                                                 |
| Message gone after its TTL | `the hidden message after its TTL`: absent from every Postgres row and every log line, written to Redis only with a TTL, gone after it                                                                                                                                                                                                                                                                                                                        |
| Account keys (ADR 12)      | `account keys and placements`: after an encode and a decode with the account key, neither the user key nor the image key (base64, base64url or hex) is in any Postgres row, API answer, log line, Redis key or Redis value; another user's receipt is `key_invalid` and queues nothing, while a recipe (ADR 13) opens another user's upload and its text is stored nowhere; after a rotation an old receipt still decodes, after a revoke it is `key_revoked` |
| Redis keys                 | `Redis holds hashes and ids only`: a full session, then every key checked against the allowed shapes, and no value holds an e-mail, an IP, a password, the message or the stego key (the `message`, `key` and `revealed` values are sealed base64url). The cached `op:{id}:view` holds the owner's user id on purpose (it answers the ownership check) and nothing else personal                                                                              |

## Findings

Fixed in this change:

- **No browser security headers.** Neither Next nor Caddy sent `X-Content-Type-Options`, `X-Frame-Options` or
  `Referrer-Policy`, so the app could be framed (clickjacking of the key and delete buttons) and a proxied image
  could be type-sniffed. Now: `apps/web/next.config.ts` sets them on the pages Next serves itself; Next skips
  them on responses proxied through its rewrites (`/api/*`, `/storage/*`), so the API sets `nosniff` on every
  JSON response and `infra/Caddyfile` sets all three on every response, storage images included. The tests
  check the Next config, the API header and the Caddyfile text; none of them runs Caddy or Next end to end.
- **Refresh token reuse did not cut off the access tokens already issued** (#96). All sessions were revoked, but
  each access token lived out its 15 minutes. Now reuse also writes `auth:revoked-before:{userId}` (the epoch
  second, TTL = the access token lifetime) and `authenticate` refuses every token of that user with `iat` at or
  before it, so a user's other sessions and a token issued in the same second are cut off too. With Redis down the
  marker cannot be written or read, so the old behaviour remains (ADR 0003): the refresh tokens are still revoked
  in Postgres, the access tokens live out their 15 minutes.
- **Presigned URLs could be cached.** `GET /images/:id` now sends `Cache-Control: no-store`, as
  `GET /experiments/:id` already did.

Not fixed here (accepted by an ADR or left for a later ticket):

- **Redis outage fails open.** Resolved by decision (#95, ADR 0003): the denylist check and the rate limiters
  keep failing open while Redis is down, so a logged-out access token works until it expires (15 minutes) and
  limits do not apply. Refresh tokens stay revoked in Postgres, and each fail-open path logs one throttled
  warning per kind (once a minute, no user data). Fail-closed was considered and rejected.
- **Redis itself still needs protecting in production.** The stego key (`op:{id}:key`) and the hidden messages
  (`op:{id}:message`, `op:{id}:revealed`) are now encrypted at rest in Redis with AES-256-GCM (#97, fixed, ADR 3),
  so a Redis dump, the AOF file or a read-only intruder sees no key and no message. What remains: the
  `HANDOFF_ENCRYPTION_KEY` lives in the API and worker environment, so someone who can read Redis and those
  processes still gets everything, and a Redis that can be written to can delete or replay values. Production
  Redis needs a password, a private network and TLS (`rediss://`, ST-23).
- **Production headers.** `infra/Caddyfile.prod` sends HSTS, nosniff, no framing and a referrer policy on every
  response (ADR 11, #98). The Content-Security-Policy comes from Next instead (`apps/web/src/proxy.ts`,
  `src/lib/csp.ts`): a fresh nonce per request, `script-src 'self' 'nonce-...' 'strict-dynamic'` and
  `style-src 'self' 'nonce-...'`, so neither scripts nor styles may be inline without it. The one inline script
  we add ourselves (next-themes) gets the nonce, every page renders per request, and zod's JIT (which probes
  `new Function`) is switched off in the browser, so production needs no `'unsafe-eval'`. `next dev` adds
  `'unsafe-eval'` and `'unsafe-inline'` for styles, because React's dev tooling and the dev overlay need them.
  The nonce policy covers pages only; Caddy gives the proxied `/api` and `/storage` responses a static
  `default-src 'none'; frame-ancestors 'none'; sandbox` on those paths alone. Server-rendered inline `style={}`
  attributes are blocked by `style-src` (a nonce does not cover attributes), so use classes; styles set from
  client code through the CSSOM (`element.style.x = ...`) are fine. The happy-path e2e test checks the header on a
  page and on the 404 page, the nonce in the HTML and that the browser reports no violation, also after opening the
  menus. HSTS has no
  `includeSubDomains` or `preload` yet.
- **Users' keys are recoverable by the server (ADR 12).** `user_keys.wrapped_key` holds each key sealed with
  AES-256-GCM under `KEY_ENCRYPTION_KEY`, with `user_keys:{userId}:{keyId}` as associated data. A database dump
  alone reveals nothing; a dump plus the KEK reveals every key and so every placement. The KEK is in the API's
  environment only (`/opt/stego/api.env` in production, not given to the worker) and must differ from
  `HANDOFF_ENCRYPTION_KEY`, which the env schema checks. Revocation wipes all of a user's envelopes; there is no
  KEK rotation tool yet, and a lost KEK makes every account key unreadable.
- **A real decompression bomb at the limit.** A genuine 4096 x 4096 image decodes to 64 MiB. That is allowed by
  design and bounded by two decode slots per process; memory limits of the API container (ST-23) are the backstop.
- **Failed logins throttle the account, not only the IP (#99).** Each login attempt takes a slot in a
  per-account counter (30 per 15 minutes, keyed by a SHA-256 of the e-mail) with an atomic increment
  before the password is checked, so a parallel burst from many IPs gets at most 30 guesses per window.
  Past that the account is locked until the fixed window ends and even the right password gets a 429.
  The trade-off: anyone who knows an e-mail can keep it locked for unknown IPs with about 2 requests a
  minute from 2 IPs (the 30 slots refill when the window ends, and two IPs can send 20 each per window). A known client, meaning an e-mail and
  IP bucket that logged in with the right password in the last 30 days, skips the account counter
  (`login-known:`, a hashed key), so the owner's usual devices are unaffected, and a success never resets
  the counter. Existing sessions and token refresh are unaffected too. Per-IP and
  per-e-mail-and-IP limits still apply, and the counter fails open while Redis is down (ADR 0003).
