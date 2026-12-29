# A5a: the archive on the home NAS

Archive roadmap step A5 is split in two. **A5a** (this design) runs the archive on the owner's home NAS for the owner alone, reachable only from the home network. **A5b** (later) opens it to the family: a real domain from outside, port forwarding or a tunnel, the step-7b rate-limit layer, a real email provider, off-site backups and a tested restore.

## Intent

The owner wants to use the archive on real hardware while it is still being built: upload his own photos, try the viewer on his phone, and find what breaks outside the dev setup. The machine is a **UGREEN DXP4800 Plus** (x86-64 Intel). It runs UGOS Pro today and may be switched to TrueNAS (24.10 and later run apps on plain Docker); both run Docker Compose, and nothing here may depend on which one it is. Later the archive may move to the cloud; what is built here must carry over without rework.

Success: on the NAS, `docker compose pull && docker compose up -d` brings up a running archive at `https://archive.home.arpa` (name configurable). The owner signs in with a password, adds a passkey, uploads photos and videos, and sees them processed, in the browser on his computer and phone at home.

## Goals

- Production Docker images for the API, the worker and the web app, built by GitHub Actions and published to GHCR.
- A compose stack for the NAS: Caddy, PostgreSQL, Garage, Mailpit, a one-shot migration, the API and the worker.
- HTTPS on the home network, so passkeys work (WebAuthn needs a secure context, which a plain `http://192.168.…` address is not).
- A documented install, first run, update and log-reading procedure the owner can follow on UGOS.
- The first owner and family created on the NAS.

## Non-goals (A5b or later)

- Access from the internet, a public domain, port forwarding or Cloudflare Tunnel.
- The second rate-limit layer and `/.well-known/*` (step 7b).
- A real email provider (Mailpit on the NAS catches all mail).
- Backups off the NAS, pgBackRest, bucket replication, restore drills.
- Multi-architecture images (amd64 only), Kubernetes, auto-update.
- A native libheif build (the WebAssembly decoder stays).

## Anti-goals

- Secrets in git, in images, or in the workflow logs.
- A dev setting leaking into the NAS: `NODE_ENV` is `production` there, so the dev defaults for auth and SMTP never apply.
- Any database, S3 or API port published on the NAS's network interfaces. Only Caddy listens (80 and 443). TrueNAS keeps its own web UI on 80 and 443 by default: the guide moves it to other ports first.
- An NAS-only path that the cloud move would have to undo. Images and compose must not assume UGOS.

## Constraints

- Hardware: Intel Pentium-class CPU, no graphics card, 24 GB RAM or more, shared with UGOS. The worker keeps its concurrency (process-blob 2, transcode 1, faces 1). The face models (A15) take about 600 MB of the worker's memory, and `FACE_THREADS` (default 2) bounds the processor threads each may use, so the first pass over a large archive is slow but leaves room for uploads.
- Images are built for `linux/amd64` only.
- Versions are pinned exactly, as everywhere in the repo: base images by tag (Node 26 on Debian slim, `postgres:18.7-alpine`, `dxflrs/garage:v2.5.0`, `axllent/mailpit:v1.34.0`, a pinned Caddy).
- The worker image needs **perl** (exiftool). ffmpeg comes from `ffmpeg-static` as in dev. Both app images are Debian slim, not Alpine: the Linux binaries of `onnxruntime-node` (faces, A15) are built against glibc and do not load on musl, and sharp's prebuilt binary must match the image's libc.
- Two database roles as in dev: migrations as the owner, the API and the worker as `swarm_app` in `swarm_keeper_app` (`db:roles`).
- Browsers upload straight to S3 with presigned URLs. Garage therefore must be reachable over HTTPS from the browser too, under its own host name, with CORS for the app's origin.
- Passkeys are bound to `PASSKEY_RP_ID`. Passkeys made against `archive.home.arpa` will not work once A5b moves to a real domain; that is accepted (only the owner uses A5a).

## Approaches

1. **Images built by GitHub Actions, published to GHCR, pulled by the NAS** (chosen by the owner). Reproducible builds that CI already checks; the NAS only pulls and runs; the same images serve the cloud later. Costs a GHCR read token on the NAS.
2. **Build on the NAS from a git checkout** (`docker compose build`). No registry, but every build runs `pnpm install` and the Angular build on a small CPU, and the NAS carries the whole toolchain.
3. **Node directly on UGOS.** Rejected: UGOS is a managed system whose updates can remove what was installed by hand, and it would not carry over to the cloud.

## Design

### Images

Three images, `ghcr.io/<owner>/swarm-keeper-{api,worker,web}`, private.

- **api:** the built API plus what the operator tools need: `db-roles.js`, `seed.js`, `family.js`, `s3-cors.js`, and the migrations with the Kysely migrator. The same image runs the one-shot `migrate` service and operator commands (`docker compose run --rm api node dist/…/family.js create …`).
- **worker:** the built worker, with perl and the face models (A15): the build runs `pnpm models:fetch`, which checks their pinned sums, and the image sets `FACE_MODELS_DIR` to where they are; nothing is downloaded at run time. They add about 190 MB. Their licence is for non-commercial research only, so the image stays private. `onnxruntime-node`'s prebuilt binary must match the image's libc, as sharp's must. It runs only the worker.
- **web:** Caddy with the built Angular app baked in. It serves the app shell (SPA fallback to `index.html`, long cache for hashed assets, no cache for `index.html` and the service worker), proxies `/api/*` to the API, and fronts Garage on the S3 host name.

Tags: `sha-<short sha>` on every push to `main`, plus `main` pointing at the latest. The workflow publishes only after the `check` job passes. It can also be run by hand (`workflow_dispatch`). Production dependencies only (`pnpm deploy --prod` or equivalent); no dev tools in the runtime images.

### Compose stack for the NAS

A new `deploy/nas/` folder: `compose.yaml`, `.env.example`, `Caddyfile` (if not baked into the web image), and an install guide.

Services:

| Service | Image | Notes |
| --- | --- | --- |
| `web` | `swarm-keeper-web` | publishes 80 and 443; Caddy data volume (holds its local CA) |
| `api` | `swarm-keeper-api` | `HOST=0.0.0.0` inside the network; no published port |
| `migrate` | `swarm-keeper-api` | one shot, as the schema owner; `api` and `worker` start after it succeeds |
| `worker` | `swarm-keeper-worker` | its temporary directory on a volume on the data disks, not the container layer |
| `postgres` | `postgres:18.7-alpine` | data on a NAS volume |
| `garage` | `dxflrs/garage:v2.5.0` | data and metadata on NAS volumes |
| `mailpit` | `axllent/mailpit:v1.34.0` | its web UI behind Caddy on its own host name, e.g. `mail.archive.home.arpa` |

All data lives under one directory set by `DATA_DIR` in `.env` (a UGOS shared folder on the data pool), so the owner knows what to back up by hand and what to keep when moving.

**The map (A11h)** lies in a folder of its own there, `map/`, which `api` reads at `MAP_DIR` (read-only): about 18 GB for zoom levels 0–12, and 31 MB of names. The operator fetches it once while setting up (`pnpm map:fetch 12`, then `pnpm places:load`) and again about once a year. The images do not hold it, and backups leave it out, since it can be fetched again. Without it everything but the map works. Caddy must not log the query strings of `/api/v1/map/*`, `/api/v1/timeline*` and `/map`: they hold the places somebody looks at.

Settings in `.env` on the NAS (never committed; `deploy/nas/.env.example` lists them with comments): `NODE_ENV=production`, `APP_HOST`, `S3_HOST`, `BETTER_AUTH_URL=https://$APP_HOST`, `PASSKEY_RP_ID=$APP_HOST`, `BETTER_AUTH_SECRET`, the Postgres owner and app passwords, `DATABASE_URL`, `DATABASE_OWNER_URL`, the Garage RPC secret, admin token and S3 key, `S3_ENDPOINT` (internal) and `S3_PUBLIC_ENDPOINT=https://$S3_HOST`, `SMTP_URL` (Mailpit), `MAIL_FROM`, `TRUSTED_PROXIES` (the Caddy hop only), `DATA_DIR`, `MAP_DIR`. The worker needs `BETTER_AUTH_URL`, `SMTP_URL` and `MAIL_FROM` as well as the API: it emails links to finished archives (A10b). An archive export keeps a second copy of its files in Garage for 7 days, so the data disks need room for it. A script generates the secrets for a fresh `.env`.

### HTTPS at home

Caddy serves `APP_HOST`, `S3_HOST` and the Mailpit host with `tls internal`: its own local CA. The owner:

1. points the names at the NAS's LAN address in the router's DNS (or in `hosts` where the router cannot);
2. exports Caddy's root certificate from the Caddy data volume and installs it as trusted on his computer and phone.

The default names end in `.home.arpa`, the name space reserved for home networks. Caddy overwrites `X-Forwarded-For` from clients, and the API trusts only Caddy (`TRUSTED_PROXIES`), as Better Auth's rate limit reads the client IP from that header.

### First run

A documented, idempotent bootstrap (a script run through `docker compose run`/`exec`, not by hand):

1. Garage: layout for the single node, import the key from `.env`, create the bucket, allow the key (the steps of `infra/dev/garage-init.sh`, against the NAS's compose project).
2. `db:roles` as the Postgres superuser, creating `swarm_keeper_app` and the `swarm_app` login with its password from `.env`. The dev-only `--dev-login` is not used.
3. Migrations (the `migrate` service does this on every start).
4. S3 CORS for `https://$APP_HOST` (`s3-cors.js`).
5. The first owner and family through `seed.js` (`SEED_OWNER_EMAIL`, `SEED_OWNER_PASSWORD`, `SEED_FAMILY_NAME`). The owner signs in with the password, turns on 2FA (mandatory for owners with a password), and adds a passkey.

### Updating

`docker compose pull && docker compose up -d`: `migrate` applies new migrations before `api` and `worker` start. The guide says how to pin a `sha-…` tag and roll back to the previous one (a migration that already ran is not undone; rolling back is for code only).

### Checks

- CI: the workflow builds the three images and runs a smoke test of the stack from `deploy/nas/compose.yaml` with the just-built images and generated secrets, on the runner. The smoke test must at least: get the app shell over HTTPS (trusting Caddy's local CA), get `401` from `/api/v1/me`, sign in as the seeded owner, upload a small photo through the presigned S3 host, and see it reach `done` with a preview. Only then are the images published.
- The existing `pnpm e2e` keeps running against the dev setup; it is not repointed at the images.
- On the NAS: the guide ends with a short manual checklist, the same steps as the smoke test plus a passkey and a video.

### Docs

- `docs/architecture/backend.md` §8: the proxy is Caddy; deployment is Docker images from GHCR with compose (NAS now, the cloud later).
- `CLAUDE.md`: the `deploy/nas` folder, the image workflow, and how to run operator commands against the NAS.
- The archive roadmap: A5 split into A5a (this) and A5b (what moved out, listed above).
- An install guide in `deploy/nas/README.md`, written for the owner: UGOS shared folder, GHCR token, `.env`, DNS names, root certificate on the computer and phone, first run, update, logs.

## Settled after the builder check (my calls)

- **Trying it on the NAS before merge.** The image workflow can be started by hand on any branch; such a run publishes `sha-<short sha>` tags only, never `main`. The NAS checklist is run on those tags before the owner merges, like the manual look at A3 and A4.
- **Images on pull requests.** Every pull request builds the three images and runs the stack smoke test without publishing, as a CI job beside `check` and `e2e` that becomes a required check. A push to `main` builds, smoke-tests and publishes. A broken Dockerfile or a missing runtime dependency is caught before merge, at the cost of a few CI minutes per PR.
- **Carried items in A5a:** the SMTP timeouts from Better Auth step 4 (connection, greeting and socket timeouts on the transport, so a dead mail server fails a request instead of hanging it) and the role-check window at start-up from step 7a (the API and worker wait for the database and the application role before serving, instead of failing on a Postgres that is still starting). Both bite on the NAS. libheif stays WebAssembly (settled above).
- **Code the stack needs** (these tools refuse production today):
  - `db:roles` gains a production mode that creates the `swarm_app` login with a password from the environment (`APP_DB_PASSWORD`); the fixed dev password stays dev-only.
  - `s3-cors` gains a production path that allows only `https://$APP_HOST`.
  - A migration runner that works in the production image without `kysely-ctl` or `src` (a small compiled runner over the Kysely `Migrator`; the dev commands stay as they are).
- **First-run order.** The bootstrap runs before the first `docker compose up` (`docker compose run` for the one-shot steps): Postgres and Garage up, roles, Garage layout and key, then the full stack, whose `migrate` service now finds the roles it grants to. `migrate` fails clearly if the roles are missing.
- **The guide** uses plain `docker compose` from a shell, which works on UGOS and on TrueNAS alike, with a short section for each system (where the data folder or ZFS dataset goes, ports, how to reach a shell). On TrueNAS, scheduled ZFS snapshots of the data dataset are recommended as local protection until A5b's off-site backups.

## Left to the builder

- Which Debian slim release for the API and worker (glibc is needed, see above), as long as sharp, perl and ffmpeg-static work.
- How the migrator runs in the image (kysely-ctl with the `.ts` migrations, which Node 26 loads directly, or a small compiled runner).
- The exact Caddyfile, cache headers, and whether it is baked into the web image or mounted.
- The secret-generation script's language (shell is fine).
- How the CI smoke test drives the upload (a small Node script with fetch is enough).
- Healthchecks and restart policies in compose.
