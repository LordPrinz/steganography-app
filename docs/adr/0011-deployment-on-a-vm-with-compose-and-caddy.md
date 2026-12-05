# 11. Deployment on a VM with Compose and Caddy

- **Status:** accepted
- **Date:** 2026-12-05

## Context

Issue #23 asks for a public deployment with releases from `main`: api and worker as compiled Bun binaries, managed
Postgres, an R2 bucket, managed Redis (password, TLS), migrations on deploy and a deploy job in GitHub Actions. The
team has no hosting account yet and the project is small, so the target has to be cheap, easy to reason about and
possible to test on a laptop before anything is paid for.

## Options

| Target                 | For                                                           | Against                                                                           |
| ---------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Fly.io                 | Managed TLS, release commands, private networking             | Needs `flyctl` and an account to try anything; its config is not testable locally |
| Railway                | Least setup                                                   | Config lives mostly in the dashboard; hard to review in a pull request            |
| One VM, Compose, Caddy | Everything is a file in the repository; runs the same locally | We patch and monitor one machine ourselves; one VM is a single point of failure   |

## Decision

One Linux VM runs `infra/compose.prod.yml`: Caddy, web (Next standalone), api, worker and a one-shot `migrate`
service. Postgres, Redis and the bucket are managed services reached through `DATABASE_URL`, `REDIS_URL` (a
`rediss://` URL with a password) and the `S3_*` variables of Cloudflare R2. Nothing stateful runs on the VM except
Caddy's certificates.

- **Images.** `infra/Dockerfile.server` has a build stage with a C compiler (`bun run native:build`, ADR 4) and
  `bun build --compile` for api and worker. The runtime stage is `debian:bookworm-slim` with CA certificates, curl
  and `libstego.so`, run by an unprivileged user (uid 10001). `STEGO_NATIVE_LIB` tells `@stego/native` where the
  library is, since a compiled binary has no source tree to resolve against. `infra/Dockerfile.web` builds Next in
  standalone mode on Node. Next resolves rewrites at build time, so `API_URL` and `STORAGE_URL` are build arguments.
- **Migrations** are a release step: the `migrate` image bundles the existing migrator and `migrations/`, and api
  and worker depend on it with `service_completed_successfully`. A failed migration stops the rollout before any new
  container starts. Migrations stay forward-only, so the previous release keeps working against a migrated schema
  only if the change was additive; that is a rule for authors of migrations.
- **Probes.** The api container's healthcheck calls `GET /api/v1/health/ready`; web waits for it and Caddy waits for
  web. The worker has no HTTP port and no probe; `restart: unless-stopped` covers a crash.
- **Front door.** Caddy is the only published service, obtains certificates itself and sets `X-Client-IP` (the
  requirement in DESIGN.md). The network has a fixed subnet and web a fixed address, so `TRUSTED_PROXIES` names
  exactly the one peer the API trusts. Caddy sends HSTS and the other security headers on every response; pages get a Content-Security-Policy from Next with a per-request nonce (`apps/web/src/proxy.ts`), and `/api` and `/storage` get a static `default-src 'none'; frame-ancestors 'none'; sandbox` from Caddy, which settles #98.
- **Pipeline.** `.github/workflows/deploy.yml` builds and pushes the four images to GHCR on every push to `main`, then
  copies the stack files over SSH and runs `docker compose up -d --wait`. A `gate` job skips the whole workflow until
  the `DEPLOY_*` secrets and the `STORAGE_URL` variable exist. CI builds the same images on every pull request
  without pushing them. The setup and the secret list are in [deployment.md](../deployment.md).
- **Application secrets** (`JWT_SECRET`, database, Redis and R2 credentials) live in `/opt/stego/.env` on the VM
  with mode 600, not stored in GitHub. They are not a hard boundary against a compromised workflow: the SSH deploy user
  is root-equivalent through the `docker` group and can read the file. As hardening, restrict the deploy key with a
  forced command (`command="...",restrict` in `authorized_keys`) that only runs the release script.

## Consequences

- Moving to Fly.io or Railway later means rewriting `compose.prod.yml` and the deploy job. The images, the
  migration step and the Caddy headers carry over.
- The CSP lives in the web app, not in Caddy, because a nonce has to be generated per request and stamped on the HTML
  Next renders. The cost is that every page is rendered per request (no static pages, no CDN caching of HTML) and
  that the nonce policy only covers what Next serves; Caddy gives the proxied `/api` and `/storage` responses their own
  static policy, on those paths only, so no page gets two. Scripts and styles need the nonce, with no
  `'unsafe-inline'`; inline `style="..."` attributes in server-rendered HTML are blocked too. Pages in the browser must not eval, which is why zod's JIT is off
  there.
- HSTS is sent without `includeSubDomains` and `preload`; add them once every subdomain is known to serve HTTPS.
- Deploys are in place with a short gap while containers restart. Zero-downtime releases would need a second
  replica of api and web behind Caddy.
- The VM, its firewall (only 80 and 443 open), updates and backups of the managed services are the team's job.
