# 3. Redis for ephemeral shared state

- **Status:** accepted
- **Date:** 2026-11-04

## Context

Login needs rate limiting (#15), and uploads will need it later. A counter in API process memory resets
on every restart and is not shared between API instances. Postgres could hold the counters, but they
are written on every request and expire within minutes, which means churn and bloat for data nobody
keeps. Bun 1.4 ships a Redis client (`RedisClient` / `Bun.redis`), so Redis adds no npm dependency.

## Decision

- Redis holds only short-lived state that can be lost: rate-limit counters and small caches.
- The API and the worker reach it through a narrow `KeyValueStore` port, shared in `@stego/kv` (`get`, `set` with TTL, `del`, atomic
  `increment`, `ping`). The composition root creates the Bun `RedisClient` adapter. Tests use an
  in-memory fake, and the same contract suite runs against a real Redis when `TEST_REDIS_URL` is set.
- The client runs with `enableOfflineQueue: false` and reconnects in the background. While Redis is
  down, commands fail at once instead of holding requests open.
- Rate limiting uses a fixed window. `INCR` and `PEXPIRE` run in one Lua script, so a counter always
  has a TTL.
- `GET /api/v1/health/ready` returns 503 when Redis does not answer within 1 s.
- The job queue stays in Postgres (`FOR UPDATE SKIP LOCKED`), because jobs must be durable and
  transactional with their rows.

## Consequences

- Docker Compose and CI each run one more service. Locally it is Redis 8 with an AOF volume and the
  port bound to `127.0.0.1`. Its password comes from `REDIS_PASSWORD` in `.env` and is never committed.
- Rate-limit keys hold a SHA-256 of the id, so e-mails and IPs are not stored in Redis.
- If Redis is lost, only counters and cache entries go with it, so it needs no backup.
- Auth (#15) keeps two things here: rate-limit counters and the logout denylist of access token `jti`s,
  each with a TTL equal to the token's remaining lifetime. Both fail open while Redis is down. Rate limits
  are skipped rather than blocking every login, since argon2 still makes each guess expensive. The
  denylist is skipped too, so a logged-out access token stays valid until it expires (15 minutes at most).
  The refresh token is revoked in Postgres either way, so the session cannot be extended.
- Refresh token reuse (#96) writes `auth:revoked-before:{userId}`, the epoch second, with a TTL of one access
  token lifetime. `authenticate` refuses that user's tokens issued at or before it. It fails open like the
  denylist: while Redis is down the marker is neither written nor read, so tokens issued before the reuse
  stay valid until they expire (15 minutes at most) while every refresh token is revoked in Postgres.
  Replaying any old stolen refresh token re-triggers the revocation. That is accepted: the attacker already
  holds a credential, and the refresh route is rate limited. The marker write is not atomic with the Postgres
  revocation, so a Redis failure between the two leaves the same fail-open window.

## Update: the hidden message in transit (#50)

Redis also carries the hidden message between API and worker, in both directions, because it may never
reach Postgres or the logs.

- Encode: the API stores the message under `op:{operationId}:message` with a 15-minute TTL in the request
  that enqueues the job. The job row only holds the operation id. The worker reads it on every attempt and
  deletes it when the job is succeeded or failed for good. If it is gone, the job fails with
  `message_expired` and is not retried.
- Decode: the worker stores the revealed message under `op:{operationId}:revealed` with a 5-minute TTL.
  The operation's `GET` returns it while the key exists. The stored result keeps only the outcome.
- Key names are built from the operation id alone, and a message may not exceed the engine's
  `MAX_MESSAGE_BYTES`.
- The worker needs Redis (`REDIS_URL`) and claims no job while Redis does not answer, since it could not
  read the message.
- With the AOF enabled, a deleted or expired message can stay in the append-only file until the next
  rewrite. Redis still holds no message for longer than its TTL, but the file is disk, so it must be
  protected like the database.

## Update: handoff values are encrypted (#97)

The stego key and the hidden messages sit in Redis for up to 15 minutes, and the AOF can keep them longer, so
`op:{id}:key`, `op:{id}:message` and `op:{id}:revealed` are sealed before they are written.

- AES-256-GCM through Web Crypto (`packages/kv/src/cipher.ts`, no new dependency). Each value gets a fresh random
  12-byte IV; the stored form is `base64url(iv || ciphertext || tag)`.
- The associated data is the Redis key name itself, which holds the operation id and the field. A value copied to
  another operation or another field does not open. A wrong key, a changed byte or a malformed value reads as
  absent, like an expired one.
- The key is `HANDOFF_ENCRYPTION_KEY`, 32 bytes in base64 (`openssl rand -base64 32`). It is required by the API
  and the worker, both validate it at start, and both must hold the same value. It is not stored in Redis.
  Changing it drops the operations in flight: their jobs fail as `message_expired`.
- The messages and the revealed text use the same code path as the key, so they are sealed too.
- This is not access control. Whoever can read Redis and the process environment still reads everything, and
  whoever can write to Redis can delete values. Redis still needs a password, a private network and TLS in
  production.

## Update: waking the worker (#52)

Redis pub/sub also tells the worker that a job was enqueued. It is a hint, not a queue.

- After the enqueue transaction commits, the API publishes an empty message on `jobs:enqueued`. A failed
  publish is logged and never reaches the client.
- The worker subscribes on a dedicated client (a subscribed connection can run almost no other command),
  renews the subscription after every reconnect, and claims at once on a message. Several messages in a row
  count as one.
- The poll loop is unchanged. A lost message, a Redis outage or a reconnect gap only delays a job until the
  next poll.

## Update: fail-open policy (#95)

Decision: the rate limiters, the access token denylist and the `revoked-before` marker keep failing open
while Redis is down. The failure is made visible and bounded instead of turned into a lockout.

- Rationale: guessing a password is bounded by the argon2id cost of every attempt, and a logged-out access
  token lives 15 minutes at most. A Redis outage must not lock every user out of the app.
- Visibility: each fail-open path emits one structured warning,
  `{"level":"warn","event":"auth_fail_open","kind":...,"suppressed":n}`, at most once per 60 seconds per kind.
  `suppressed` counts the failures skipped since the previous line, and is reported only by the next failure
  after the window; if the outage ends first, those counts are never logged. The line holds no user, token, IP
  or error text. The JSON shape with `event` and `kind` fields is new on purpose: it is meant to be filtered
  by log tooling, unlike the free-text lines elsewhere.
- Kinds and where they come from:
  - `denylist`: the denylist write in `logout`, and the denylist read in `authenticate`.
  - `revoked-before`: the marker write on refresh token reuse, and the marker read in `authenticate`.
  - `rate-limit`: the login failure counter, the known-client read and write in `POST /auth/login`, and the
    limiter checks in `lib/rate-limit.ts`.
- Out of scope: the cache and progress fallbacks in `modules/operations/service.ts` degrade to Postgres
  without being reported here. That is intentional and tracked separately.
- Health: `/health/ready` already answers 503 with `redis: "down"`, so no extra degraded flag exists. The
  api container healthcheck calls it, but that only gates startup order and the deploy's
  `docker compose up --wait`; nothing restarts an unhealthy container or takes the API out of rotation
  (Caddy proxies to web without an active check), so users keep being served while Redis is down.
- Hard exception: Postgres stays the source of truth for refresh tokens. Logout and refresh token reuse
  revoke them there without Redis, so a session cannot be extended during an outage (tests in
  `modules/auth/service.test.ts` and `security.test.ts`). Only the already issued access tokens outlive it.
- Rejected: failing closed on auth routes. It turns a Redis blip into a full outage of login and every
  protected route, to close a window of at most 15 minutes that needs a stolen access token and a Redis
  outage at the same time. Failing closed only for logout and reuse would add errors on the one path where a
  user wants out, with no gain, since Postgres already revokes the refresh tokens.
