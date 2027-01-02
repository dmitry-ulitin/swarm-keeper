# CLAUDE.md

Guidance for Claude Code in this repository.

## Project

**Swarm Keeper** is a family archive for photos and documents with access for the whole family. Whoever runs it is the operator: one installation serves several families, on their own server or in the cloud. Components:

- NestJS API and workers;
- Angular 22 web app;
- a separate native mobile app (its stack is not chosen yet, and it lives outside this repo).

**Status:** in development. The documents in `docs/` are the specification. Read the relevant one before starting a task.

| Topic | Document |
| --- | --- |
| Backend, data model, API contract | `docs/architecture/backend.md` |
| Authentication (Better Auth), roles | `docs/architecture/authentication.md` |
| Web app (Angular) | `docs/architecture/frontend.md` |
| Languages (en + ru) across layers | `docs/architecture/i18n.md` |
| Design system, glossary, components | `docs/design/README.md`, `docs/design/tokens.json`, `docs/design/components/` |

## Language

- Everything in the repository is in English: code, comments, docs, commit messages, PRs and issues.
- Russian appears only in `ru` translation files and in the bilingual glossary.
- The owner may write to you in Russian. Reply in the language of the message.

## Layout

The monorepo uses pnpm workspaces (Node 26, pnpm 12). Module boundaries are enforced by Sheriff (`sheriff.config.ts`, checked by ESLint).

```
apps/api       @swarm-keeper/api      NestJS (Express adapter), routes under /api/v1
apps/worker    @swarm-keeper/worker   same codebase, worker mode: imports API modules from @swarm-keeper/api
apps/web       @swarm-keeper/web      Angular 22, zoneless, no SSR
libs/shared/permissions   @swarm-keeper/permissions    Better Auth access control: roles + statements, used by api and web
libs/shared/design-tokens @swarm-keeper/design-tokens  generated from docs/design/tokens.json (Style Dictionary)
libs/web/api-client       @swarm-keeper/api-client     generated from the OpenAPI spec — never edit by hand
libs/web/core             @swarm-keeper/web-core
libs/web/ui               @swarm-keeper/web-ui
libs/web/features/<name>  @swarm-keeper/feature-<name>  layers in src/{data-access,feature,ui}
```

- Libraries are source-only: `exports` points at `src/index.ts`, and the apps compile them. Aliases live in `tsconfig.base.json`.
- `apps/api` and `apps/worker` declare their own `paths` in `tsconfig.json`, listing only the packages the backend may use. Add a new shared library there too.
- `libs/shared/*` are compiled into the API and worker under `nodenext`, so their relative imports use `.js` suffixes (their tsconfig enforces it).
- Every app keeps an `index.ts` in `src/`: without it Sheriff does not treat the app as a module and skips its rules. Boundary regression tests live in `tools/boundaries`.
- API modules live in `apps/api/src/modules/<name>` and are reachable from other modules only through their `index.ts`.
- `apps/api/src/database` is the Kysely connection (`DatabaseModule`, token `DATABASE`); any API module may import it through its `index.ts`. A runtime dependency of API code must also be listed in `apps/worker/package.json`, because the worker compiles API sources.
- Dependency versions are pinned exactly; shared ones go in the `catalog:` of `pnpm-workspace.yaml`.

## Commands

```
pnpm install                                  install everything
pnpm models:fetch                             download the face models into .models (289 MB once, sums checked); needed by the worker, pnpm test and pnpm e2e
pnpm map:fetch [max zoom level]                download the map of the world and the names of places into .map (levels 0-6 by default, 45 MB; 12 for a real archive, 18 GB; needs Docker); --names for the names only. Not needed by tests or CI
pnpm build                                    build all apps
pnpm typecheck                                type-check every package
pnpm test                                     unit tests (Vitest) in every package
pnpm e2e                                      Playwright end to end (needs pnpm infra:up; first run: pnpm --filter @swarm-keeper/web-e2e exec playwright install chromium)
pnpm lint                                     ESLint + Sheriff boundary rules + pnpm i18n:check (en/ru keys)
pnpm format                                   Prettier
pnpm --filter @swarm-keeper/<pkg> <script>    run one package's script, e.g. start or test
pnpm exec sheriff list <api|worker|web>       show modules and their tags
pnpm tokens:build                             regenerate libs/shared/design-tokens/src/tokens.css after editing docs/design/tokens.json
pnpm icons:build                              regenerate libs/web/ui/src/icons/icons.ts after editing libs/web/ui/icons.json
pnpm openapi                                  regenerate apps/api/openapi.json from the controllers' @nestjs/swagger decorators
pnpm api-client:build                         regenerate libs/web/api-client/src/schema.ts (types) from apps/api/openapi.json
```

- After changing a route under `/api/v1`, run `pnpm openapi && pnpm api-client:build` and commit both files. CI fails when they are stale, and runs `oasdiff breaking` against the base branch on pull requests. Every route needs `@ApiOperation({ operationId })`. Shared schemas are plain JSON-schema objects in each module's `openapi.ts`, referenced with `ref('Name')`, and errors use `@ApiErrors(...)` (the `ApiError` schema).

## Local infrastructure

Development only: `compose.yaml` runs the infrastructure, and the apps run on the host via `pnpm`. The production deployment stack is undecided.

| Service | Image | Port (127.0.0.1) |
| --- | --- | --- |
| PostgreSQL, database `swarm_keeper` | `postgres:18.7-alpine` | 5432 |
| Garage (S3), bucket `swarm-keeper`, region `garage`, CORS for the web dev and e2e origins | `dxflrs/garage:v2.5.0` | 3900 |
| Mailpit (SMTP + web UI) | `axllent/mailpit:v1.34.0` | 1025, 8025 |

```
pnpm infra:up      start and bootstrap (idempotent: creates the Garage layout, dev key and bucket)
pnpm infra:down    stop, keep data
pnpm infra:reset   stop and delete all data
pnpm infra:logs    follow logs
pnpm infra:check   smoke test; CHECK_PROXY=1 also checks the web dev proxy
```

```
pnpm db:roles          create the application role swarm_keeper_app once per cluster, as an admin (DATABASE_ADMIN_URL, else DATABASE_OWNER_URL); --dev-login also creates swarm_app (local clusters, not in production)
pnpm db:migrate        apply pending migrations (apps/api/migrations) as the schema owner (DATABASE_OWNER_URL), the dev database by default
pnpm db:migrate:down   undo the last migration
pnpm db:new <name>     create a migration file
pnpm db:types          regenerate apps/api/src/database/schema.ts from the dev database (as the owner)
pnpm db:seed           create the first owner and family (SEED_OWNER_EMAIL, SEED_OWNER_PASSWORD, SEED_FAMILY_NAME)
pnpm places:load       put the names of places from .map/places into the database (as the owner); the worker then names all photos
pnpm db:demo --email <member's email> [--count 50000]   add a synthetic archive, 1978 to 2026: private and family photos, some from another member, some favorites, some with tags and descriptions, most with a place, uploaded over two years (NODE_ENV=development only)
```

- Run `pnpm db:types` after every migration and commit `schema.ts`; never edit it by hand.
- Two database roles: migrations, codegen and test resets run as the schema owner (`DATABASE_OWNER_URL`, the compose superuser `swarm` in dev); the API, worker, `db:seed` and `family:*` connect as `swarm_app`, a login in `swarm_keeper_app`, which is not a superuser and does not bypass RLS (`DATABASE_URL`). `pnpm infra:up` creates the roles. Migrations never create roles, and import nothing from `src` (Node loads them as plain `.ts`). Tests that run DDL use `ownerDatabase()` from the identity testing helpers.
- Better Auth runs inside the API at `/api/auth/*`; every other route needs a session unless marked `@AllowAnonymous()`. Its settings (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `PASSKEY_RP_ID`) have dev defaults only when `NODE_ENV` is `development` or `test` (Vitest sets `test` when `NODE_ENV` is unset); run the API and `pnpm db:seed` locally with `NODE_ENV=development`. The API listens on `127.0.0.1` unless `HOST` is set.
- API tests drop and recreate `swarm_keeper_test` and migrate it, the email tests read Mailpit, and the upload tests use Garage, so the infrastructure must be up (`pnpm infra:up`).
- `pnpm s3:cors` (run by `infra:up`) lets browsers on the web dev and e2e origins upload straight to the dev bucket. Upload settings: `S3_PUBLIC_ENDPOINT` (host in presigned URLs, default `S3_ENDPOINT`) and `UPLOAD_MAX_BYTES` (default 20 GiB).
- The queue is pg-boss in the `pgboss` schema, created by a migration; the API only sends jobs, `apps/worker` works them (run it to see uploads reach `done` and assets get previews).
- The worker reads metadata with `exiftool-vendored`, which needs **perl** on the host; previews use the prebuilt `sharp`, HEIC goes through `libheif-js` (WebAssembly), videos use ffmpeg from `ffmpeg-static` (downloaded by `pnpm install`; `FFMPEG_PATH` overrides it), and PDF first pages render with `pdfjs-dist` on the prebuilt `@napi-rs/canvas` in a worker thread (`media/pdf-render.worker.ts`, listed in the worker's `tsconfig.build.json` because nothing imports it), and documents' text is read by the `asset.extract-text` job: the PDF text layer, or OCR with `tesseract.js` (WebAssembly) and the `rus`/`eng` models from the npm packages `@tesseract.js-data/*` (never fetched at runtime), and ZIP downloads are built by `export.build` / `export.build-large` with `yazl` straight into storage (JPEG for printing through `sharp` and exiftool; an archive export is built part by part and `export.announce` emails its link, so the worker needs `BETTER_AUTH_URL`, `SMTP_URL` and `MAIL_FROM`), and faces on photos are found by `face.find` with `onnxruntime-node` and InsightFace's `buffalo_l` models (licence: non-commercial research only), then put into groups and suggestions by `face.group`, so no other OS packages are needed. The models are never committed nor fetched at run time: `pnpm models:fetch` puts them into `.models`, or `FACE_MODELS_DIR`; `FACE_THREADS` (default 2) is the threads each may use. A worker without them says so in its log and does everything else, while photos wait. The map file and the names of places are in `MAP_DIR` (default `.map`, never committed, in no image and no backup): the API serves the map from it, `pnpm places:load` reads the names, and the worker gives each photo its nearest town (`place.name`). Without them photos work and the map says that it is not installed. Tests use the tiny ones in `apps/api/test/fixtures/map`. Media test fixtures live in `apps/api/test/fixtures`; `make-fixtures.sh` regenerates them in a throwaway Alpine container.
- `pnpm db:types` leaves out the `pgboss` schema and maps `timestamp` (without zone) to `string`: `taken_at_local` is read as text, never shifted by the process's zone.
- Auth emails go over SMTP (`SMTP_URL`, `MAIL_FROM`); in development they land in Mailpit at http://127.0.0.1:8025.
- Every setting has a dev default (`compose.yaml`, `infra/dev/env.sh`). Copy `.env.example` to `.env` only to override one.
- `pnpm --filter @swarm-keeper/web start` serves the web app on 4200 and proxies `/api` to the API on 3000, so both share one origin.

Operator commands:

```
pnpm family:create --name <name> --owner-email <email> [--locale en|ru]   new family, owner invitation mailed
pnpm family:invite-owner --family <slug> [--owner-email <email>]          new owner invitation for a family without an owner
pnpm family:list                                                          families, owners, members, pending owner invitations
```

- The `family:*` commands are the operator's tools. The inviter is the operator's own verified account (`OPERATOR_EMAIL` or `--inviter`), and the invitation goes out over SMTP for real. Locally run them with `NODE_ENV=development`, like `pnpm db:seed`.

## Invariants (do not break without updating the docs)

**Tenancy and access**
- Every archive table has `family_id` (= Better Auth `organization.id`) and a PostgreSQL RLS policy: its migration calls `select enable_family_rls('<table>')` right after `create table` (policy `family_isolation`, forced RLS, grants to `swarm_keeper_app`).
- A non-archive table (no `family_id`, e.g. the `pgboss` schema) grants to `swarm_keeper_app` explicitly in its own migration; there are no default privileges.
- Family work runs in `FamilyDb.run(ctx, trx => …)` (`apps/api/src/database`), which sets `app.family_id` and `app.user_id` with `set_config(…, true)` for that transaction. `ctx` comes from `@Family()` on a `@RequirePermission` route (the verified `member` row) or, in the worker, from the job; only in the `/departed/:familyId` routes does it come from the caller's own private files marked `trashed_with_member`, for someone no longer in the family, and only in the `/links/:secret/*` routes from an album's link, with nobody behind it (`SYSTEM_ACTOR`). Outside `run` an archive table shows no rows; the one exception is `findLink`, which sees the one link whose exact secret it sets.
- Authorization lives in the service layer and uses `libs/shared/permissions`. The UI hides actions using the permission list from `GET /me`, but the server always checks again.
- Private assets (`visibility = private`) are visible only to their owner, whatever the role. The one exception: in a private album that its author opened by a link, friends see the author's own ones.
- A family album holds only assets the family sees: whatever makes an asset private takes it out of them (`leaveFamilyAlbums`), in the same transaction. Nothing private gets into one, and no album with something private becomes one, unless its owner agreed to show it to the family.
- What is one's own is one's own whatever the role: `update` and `delete` mean one's own records, `create` brings in new things, `manage` changes others'.
- Links for friends (A16) show an album to people without an account through `/links/:secret/*` alone (`modules/links`), anonymous routes whose code never reads the session. What friends see is decided by `guestAssets` alone: the page, pictures, cover, counts, downloads and the ZIP all read through it, never through `visibleAssets` or as the album's author.
- The ZIP of a shared album belongs to the files it was made from (`album_link_zip.files`): one holding a file friends no longer see is never handed out, and who asks anew gets one of exactly what friends see now.
- A link's secret goes into no log, audit event, error or job, and a guest answer names nobody: no family, people, file names, places or tags, nor how much was left out. Only a downloaded file carries its own name.
- What one sees of faces (groups, sizes, suggestions, counts, avatars, the filter) depends only on photos one sees: every read goes through `visibleAssets`, and averages of the family's layer are made of faces on family photos only. The jobs only group and suggest; a name takes a person's answer. Face vectors never go into an API answer, a log, an audit event or an export.
- IDs are UUIDv7.
- A place given by hand (`asset_place`) wins over what the file says (`photo_meta`) in every read; read places through `assets/asset-place.ts`, never from `photo_meta` alone.
- The map asks no outside server for anything: map, fonts, styles, scripts and names come from our origin. Coordinates and the map's position never go into a log or an audit event. A circle's number, its panel and the timeline under `place` are the same set of photos.

**Storage**
- Bytes are stored only in S3-compatible storage, behind the `BlobStorage` interface.
- A `blob` holds one file's bytes per family (unique on `family_id, sha256`); an `asset` is one owner's record pointing to it.
- Originals are immutable; derivatives can always be regenerated.
- `asset.blob_id` is the file shown. The uploaded one is `coalesce(original_blob_id, blob_id)`, read through `uploadedBlob` (`assets/picture-edits.ts`); a corrected copy is always made from it. A URL of a picture carries its `pictureVersion`: make it with `pictureUrl`/`previewUrl`.
- A document may be made of pages (assets of the kind `page`, never in an API answer). Its file is then a PDF made of them (`document.build-pdf`), never sent while it is behind them. A page always has the owner, visibility and trash state of its document; lock the document before its pages.
- Clients upload directly via presigned URLs and multipart.
- The "already exists" answer may consider only the user's own assets and the family's shared assets. It must never reveal that someone else's private file has the same bytes.
- Previews are served through stable URLs (`/assets/:id/thumb?size=256|512`) that answer with a 302 to a presigned URL.

**API**
- All routes are under `/api/v1`, and changes within a version are additive only. The OpenAPI spec is checked with `oasdiff` in CI.
- Errors are codes with params (`{ code, params }`), never human-readable text.
- Synced tables have `updated_at`. Permanent deletes write a `tombstone` row.
- State-changing actions (upload, delete, restore, metadata edits, invitations, role changes) write an `audit_event` in the same transaction.

**Auth (Better Auth)**
- Sign-up is invite-only, enforced by the `user.create.before` hook.
- The invitation link verifies the email, and only when the sign-up email matches the invitation email.
- 2FA is mandatory for owners and admins who sign in with a password.
- Only the organization, passkey, twoFactor and bearer plugins are enabled. Google/Apple sign-in stays off, and so does `cookieCache`.
- Pin `better-auth` versions exactly. Check option names against the docs of the installed version.

**Retention**
- The trash keeps items for 30 days.
- When a member leaves, their shared files stay with the family. Their private files are deleted after 30 days.

**Frontend (Angular 22)**
- Use standalone components, zoneless change detection and OnPush everywhere.
- State lives in signals: `httpResource` for simple reads, NgRx SignalStore per feature (provided on the lazy route, not in root). Use RxJS only for real streams, such as the upload queue.
- Forms use Signal Forms. There is no SSR. The web app is a PWA without offline mode: the service worker caches the app shell only.
- Templates contain no literal text. Translations use Transloco with per-feature `i18n/<feature>/en.json` and `ru.json` and ICU plurals. Dates, numbers and sizes go through `Intl`.
- CI fails on missing keys.
- Layouts have no fixed widths, because Russian strings run 20–30% longer.
- Styling uses tokens only (no raw colors or px). Material is themed through `--mat-sys-*` overrides.
- Compact mode is the default. Large mode is `html[data-size="large"]`.
- Feature folders have three layers: `data-access`, `feature`, `ui`. Features never import each other.

## Tests

- Vitest for unit tests: stores, the permission directive, the gallery layout, the upload queue.
- Playwright for end-to-end tests (`apps/web-e2e`, `pnpm e2e`): it starts the real API on 3100 and the worker against a fresh `swarm_keeper_e2e` database, and the web dev server on 4300, with Postgres, Mailpit and Garage from `pnpm infra:up` (the worker needs perl and the face models: `pnpm models:fetch`). Every scenario runs in `chromium-en` and `chromium-ru`; passkeys use Chromium's virtual authenticator. `pnpm test` does not run it.
- CI (`.github/workflows/ci.yml`) runs on every pull request and on `main`: job `check` (lint, typecheck, build, `pnpm test` against Postgres and Mailpit service containers) and job `e2e` (Playwright, with Garage from `compose.yaml`). Lint fails on `.skip`, `.only`, `.todo`, `.skipIf`, `.runIf` and `.fixme` in spec files.
- Never skip these auth integration tests:
  - sign-up without an invitation is rejected;
  - an unverified email can't accept an invitation;
  - a viewer can't upload;
  - another family's data is inaccessible.

## UI verification

After any change to a template, styles, or theme, before reporting the task as done:

1. Open the affected page via Playwright (start the dev server if it is not running).
2. Take screenshots at 1440px and 375px wide, and actually look at them.
3. Check layout:
   - consistent spacing, aligned edges, no horizontal scroll, no clipped text
   - controls in one row share the same height and baseline, especially
     buttons next to `mat-form-field` (its subscript area shifts alignment)
   - no double gaps from the `mat-form-field` subscript area plus margin/gap
   - icons are vertically centered with their text
4. Check theming:
   - colors, typography, and shape come from our customized Material theme;
     no default Material palette and no hardcoded values
   - no new `::ng-deep`, `!important`, or `.mat-mdc-*` / `.mdc-*` overrides;
     use the theme instead
5. Check the states that apply: empty, loading, validation errors, disabled,
   long text. Open dialogs, selects, menus, and datepickers too: they render
   in an overlay and can miss component-scoped styles.
6. Fix every issue found and take new screenshots. Repeat until clean.

Never claim the UI is done based on code alone. If you could not open the page,
say so explicitly. In the final message, list the pages, widths, and states
you checked.

## Working rules

- If a change contradicts a document in `docs/`, update the document in the same change, or ask first.
- Keep `docs/design/tokens.json` as the single source of design values.
- Commits follow Conventional Commits (`feat(api): …`, `fix(web): …`, `docs: …`).
- Never commit secrets. Configuration goes through environment variables, with an `.env.example` committed.

## Open questions

- Which email service sends the emails.
- Whether SSO into other self-hosted services will be needed.
- The native app's stack.
