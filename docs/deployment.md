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
approved run on `main` can read the key. The workflow also refuses to build or deploy from any other ref.

The deploy user is root-equivalent on the VM (it runs Docker). To limit what a leaked key can do, pin it in
`authorized_keys` to a forced command that only runs the release steps, with the `restrict` option.

## A release

A push to `main` runs `deploy.yml`: gate, four image builds, then on the VM `docker compose pull` and
`up -d --wait`. Compose first runs `migrate` (the repository's migrator, `packages/db`), then starts api and worker,
then web and Caddy. The job fails if the migration fails or a container does not become healthy within four minutes.
Images are tagged with the commit SHA and `latest`.

To roll back, run the previous commit's tag by hand on the VM:
`IMAGE_PREFIX=ghcr.io/<owner>/<repo> IMAGE_TAG=<sha> docker compose --env-file .env -f compose.prod.yml up -d --wait`.
Migrations are not undone.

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
