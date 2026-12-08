# Deployment

How the production stack is set up and released. The decision and its trade-offs are in
[ADR 11](adr/0011-deployment-on-a-vm-with-compose-and-caddy.md).

## Pieces

| Piece                   | Where                            | Notes                                                               |
| ----------------------- | -------------------------------- | ------------------------------------------------------------------- |
| web, api, worker, Caddy | one VM, `infra/compose.prod.yml` | Images come from GHCR (`ghcr.io/<owner>/<repo>-<name>`)             |
| Postgres                | managed (any provider, TLS on)   | `DATABASE_URL`, with `?sslmode=require` where the provider needs it |
| Redis                   | managed, password and TLS        | `REDIS_URL=rediss://:<password>@<host>:<port>/0`                    |
| Bucket                  | Cloudflare R2, private           | `S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com`            |

## One-time setup

1. VM with Docker and the Compose plugin; the firewall allows 22, 80 and 443 only. DNS for the site name points to it.
2. Create `/opt/stego` owned by the deploy user, and `/opt/stego/.env` with mode 600. Start from
   [`infra/production.env.example`](../infra/production.env.example) and fill in the real values there, never in git.
3. Create the managed Postgres, Redis and R2 bucket, and put their connection data into that file. Also generate
   `HANDOFF_ENCRYPTION_KEY` with `openssl rand -base64 32` and put it there. The API and the worker encrypt the stego
   key and hidden messages in Redis with it and refuse to start without it. Changing it fails the operations in
   flight.
   Both services must read the same value, and it must already be in `/opt/stego/.env` before the first deploy
   that includes this change; without it the new containers refuse to start. Values written before the change are
   plaintext and read as absent, so operations in flight during that deploy fail, and each service logs one
   `handoff_unreadable` warning per field kind and minute.
   Also create `/opt/stego/api.env` (mode 600) from [`infra/api.env.example`](../infra/api.env.example) with
   `KEY_ENCRYPTION_KEY`, again from `openssl rand -base64 32` and different from `HANDOFF_ENCRYPTION_KEY`. Only the
   API container reads this file. The API seals users' stego keys with it (ADR 12) and refuses to start without it.
   Keep a copy of it apart from the database backups: losing or changing it makes every stored key unreadable, so
   no image placed with an account key can be decoded through the app any more. A leak of it together with the
   database reveals every user's key.
4. Make a deploy key (`ssh-keygen -t ed25519`), add the public half to the deploy user's `authorized_keys`, and
   collect the host key with `ssh-keyscan -t ed25519 <host>`.
5. Add the GitHub settings below. Until all of them exist, `deploy.yml` skips itself.

## GitHub settings

Repository secrets (Settings, Secrets and variables, Actions). The workflow also uses the built-in `GITHUB_TOKEN`
to push to GHCR and to log the VM in for the pull.

| Secret               | Content                                               |
| -------------------- | ----------------------------------------------------- |
| `DEPLOY_HOST`        | Host name or IP of the VM                             |
| `DEPLOY_USER`        | SSH user that owns `/opt/stego` and may run Docker    |
| `DEPLOY_SSH_KEY`     | Private deploy key                                    |
| `DEPLOY_KNOWN_HOSTS` | Output of `ssh-keyscan`, so the job pins the host key |

Repository variable:

| Variable      | Content                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------- |
| `STORAGE_URL` | The R2 endpoint, same as `S3_ENDPOINT`. Public, baked into the web image for the `/storage` proxy |

Better: store the `DEPLOY_*` secrets in the `production` environment (Settings, Environments) instead of as
repository secrets, restrict that environment to the `main` branch and add a required reviewer. Then only an
approved run on `main` can read the key. The workflow also refuses to build or deploy from any other ref. Set the
environment's deployment branches to `main` only; without that restriction a run from another ref could reach the
secrets if the workflow guard were ever edited.

The deploy user is root-equivalent on the VM (it runs Docker). To limit what a leaked key can do, pin it in
`authorized_keys` to a forced command that only runs the release steps, with the `restrict` option.

## A release

A push to `main` runs `deploy.yml`: gate, four image builds, then on the VM `docker compose pull` and
`up -d --wait`. Compose first runs `migrate` (the repository's migrator, `packages/db`), then starts api and worker,
then web and Caddy. The job fails if the migration fails or a container does not become healthy within four minutes.
Images are tagged with the commit SHA and `latest`.

## Rolling back

Open Actions, Deploy, Run workflow, choose `main` and enter the full commit SHA of an earlier release in
`rollback_tag`. The run skips the image builds and the migration, goes through the same `production` environment
and secrets as a deploy, uploads `infra/rollback.sh` with the stack definition and runs it on the VM. Only
`main` can start it, and the tag must be a 40-character hex SHA. Images are kept in GHCR under every release SHA, so
any release whose tag was not deleted works.

By hand, on the VM, with the registry login in place:

```bash
cd /opt/stego
IMAGE_PREFIX=ghcr.io/<owner>/<repo> ./rollback.sh <sha>
```

The script pulls first and stops when the tag does not exist, so a typo changes nothing, then runs
`up -d --wait`. Migrations are not undone: the older `migrate` image applies nothing and ignores newer migrations,
so the older code has to work with the schema as it is now. Migrations are forward-only; when a release changed
the schema in a way the previous code cannot read, ship a fix forward instead.

Rollback is manual on purpose (decision recorded for PR #107): a failed deploy fails the run and leaves the VM
in whatever state `up --wait` reached, and a person picks the release to return to. An automatic rollback would
have to guess whether the failure was the code, the migration or the environment, and the old code may not run
against a migrated schema. Things to know when you do it:

- A rollback run waits in the same `deploy` concurrency group as deploys. A push to `main` that arrives while it is
  queued can supersede it, so check in Actions that the run you started actually executed.
- A rollback applies the current `compose.prod.yml` (uploaded from `main`) with the old images. A release that
  changed the Compose file together with the code is not restored as a whole.
- After a rollback, `main` still contains the bad commit and the next push deploys it again. Revert it on `main`
  (or fix forward) before merging anything else.

## Container hardening

`compose.prod.yml` starts every container with all capabilities dropped (Caddy gets back `NET_BIND_SERVICE` only),
`no-new-privileges`, a read-only root filesystem, a process limit and a memory limit. Writable paths are tmpfs:
`/tmp` everywhere, `/config` for Caddy and Next's cache directory `apps/web/.next/cache` for the web container, each
capped in size (`size=64m`; 16m for `/config`) and mounted `noexec,nosuid,nodev` (Docker's tmpfs default).
Caddy's certificates live in the `caddy-data` volume. When a service needs another writable path, add a tmpfs or
volume for that path instead of dropping `read_only`.

The worker has no port, so its image checks a heartbeat file instead. The worker's poll loop rewrites
`/tmp/worker-heartbeat` once per iteration (every second while idle) and every 30 seconds while a job runs, and the
healthcheck fails when the file is older than five minutes. That detects a poll loop that has stopped progressing,
for example one stuck on a hung call. A long synchronous native call blocks the loop and every timer, so one that
outlasts the window also looks stale; five minutes is far above the seconds a step of the largest accepted image
(4096x4096) takes. A worker that turns `unhealthy` (`docker compose ps`) is not restarted by Compose; look at it
with `docker compose logs worker` and restart it by hand. A failed heartbeat write is logged and does not stop the
worker.

Pinned inputs: GitHub Actions are referenced by full commit SHA with the version in a trailing comment, and the base
images in `infra/Dockerfile.*` and `compose.prod.yml` by tag and `@sha256:` digest together (`image:tag@sha256:...`). Dependabot
(`.github/dependabot.yml`) updates actions, Dockerfiles and the Compose file and rewrites SHA and digest together.
To pin a new reference yourself, use `gh api repos/<owner>/<repo>/git/ref/tags/<tag>` (dereference an annotated tag
with `git/tags/<sha>`) or `docker buildx imagetools inspect <image>:<tag>`.

## Network and client IPs

Compose gives the web container a fixed address, `WEB_IPV4` (default `172.28.0.10`) inside `WEB_SUBNET` (default
`172.28.0.0/24`), and passes the same `WEB_IPV4` to the API as `TRUSTED_PROXIES`, so the trusted peer cannot drift
from the real one. Set both in `/opt/stego/.env` when the default range overlaps a VPC or VPN range, and keep
the address inside the subnet. Changing `WEB_SUBNET` makes Compose recreate the network, which briefly
takes the stack offline. Do not set `TRUSTED_PROXIES` there; the Compose value wins anyway.

Rate limits and the login throttle key on the client IP that Caddy puts in `X-Client-IP` from the connection's
remote address. Docker's userland proxy (`docker-proxy`) can hide it: IPv6 connections that are forwarded through
it reach Caddy from the bridge gateway, and then all IPv6 clients share one bucket. Check it after the first
deploy and after changing the Docker daemon settings:

```bash
# 1. Add a bare `log` line to the site block of /opt/stego/Caddyfile.prod and restart caddy (remove it afterwards).
# 2. From an IPv6 host and from an IPv4 host (and ideally a second IPv6 host):
curl -6 -s -o /dev/null https://<site>/api/v1/health
curl -4 -s -o /dev/null https://<site>/api/v1/health
# 3. Read the peer address Caddy saw:
docker compose --env-file .env -f compose.prod.yml logs --tail 20 caddy | grep -o '"remote_ip":"[^"]*"'
```

What to look for: `remote_ip` is the address of the client, not the bridge gateway (`172.28.0.1` for the default
subnet) or another Docker-internal address. When it is the gateway, fix Docker, not the application:

1. Enable IPv6 NAT in `/etc/docker/daemon.json` with `{"ipv6": true, "fixed-cidr-v6": "<ULA /64>", "ip6tables": true}`
   and restart Docker, or
2. turn the userland proxy off with `{"userland-proxy": false}` so the kernel's NAT keeps the source address, or
3. serve IPv4 only: publish just the IPv4 DNS record and leave `AAAA` out.

With IPv4 only (the default Docker setup does not publish IPv6 ports) every client is distinct already.

## Security headers

Caddy sets HSTS, nosniff, no framing and a referrer policy on every response. Pages get their Content-Security-Policy
from the web container with a per-request nonce (`apps/web/src/proxy.ts`), so Caddy must pass it through unchanged and
must not add a second policy to a page. Only `/api/*` and `/storage/*`, which are JSON and images, get a static
`default-src 'none'; frame-ancestors 'none'; sandbox` from Caddy (`@nonpage` in `infra/Caddyfile.prod`). After a deploy, check both:

```bash
curl -sI https://<site>/sign-in | grep -i content-security-policy   # one policy, 'nonce-...', no 'unsafe-inline'
curl -sI https://<site>/api/v1/health | grep -i content-security-policy   # default-src 'none'; ...; sandbox
curl -sI https://<site>/storage/ | grep -i content-security-policy        # the same static policy
```

Pages are rendered per request, so they are not cached.

## Checking images locally

```bash
docker build -f infra/Dockerfile.server --target api -t stego-api .
docker build -f infra/Dockerfile.server --target worker -t stego-worker .
docker build -f infra/Dockerfile.server --target migrate -t stego-migrate .
docker build -f infra/Dockerfile.web --build-arg STORAGE_URL=http://localhost:9000 -t stego-web .
```

To run the whole stack against the services of `bun run infra:up`, point `DATABASE_URL`, `REDIS_URL` and `S3_ENDPOINT`
at `host.docker.internal`, use `IMAGE_PREFIX=stego IMAGE_TAG=latest` and `SITE_ADDRESS=:80`, and start
`compose.prod.yml` with that env file saved as `.env` next to it.
