# Archive Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member's file goes from a client straight into S3, the worker re-hashes it, and it becomes a family `asset` (deduplicated per family, under RLS, with an `audit_event`).

**Architecture:** A new `storage` API module wraps S3 behind `BlobStorage`. The `jobs` module owns a pg-boss instance whose schema is created by our migration (the app role has no DDL). The `assets` module owns the upload routes, the verification job and the cleanup job; `audit` exposes one function that writes an event inside the caller's transaction. All archive data is read and written in `FamilyDb.run`.

**Tech Stack:** NestJS 12, Kysely, PostgreSQL 18 RLS, pg-boss 12.x (pin exactly; 12.42.0 at writing), `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (pin exactly; 3.1189.0 at writing), Garage v2.5.0, Vitest + supertest.

**Spec:** `docs/superpowers/specs/2026-12-14-archive-core-design.md`

## Global Constraints

- All routes under `/api/v1` (global prefix in `configure-app.ts`); errors are `{ code, params }` thrown as `HttpException({ code, params })`.
- Every archive table: `family_id uuid not null references organization(id)`, `id uuid primary key default uuidv7()`, then `select enable_family_rls('<table>')` right after `create table`.
- Non-archive tables (pg-boss) grant explicitly to `swarm_keeper_app` in their migration.
- Archive data only inside `FamilyDb.run(ctx, trx => …)`; S3 calls never happen while a `run` transaction is open.
- Object key: `families/{familyId}/blobs/{blobId}/original`.
- Accepted MIME: `image/*`, `video/*`. `UPLOAD_MAX_BYTES` default `21474836480` (20 GiB).
- Error codes: `UNSUPPORTED_MEDIA_TYPE`, `FILE_TOO_LARGE` (`{ max }`), `INVALID_REQUEST` (`{ field }`), `UPLOAD_INCOMPLETE`, `HASH_MISMATCH`, `UPLOAD_MISSING`, `UPLOAD_EXPIRED`, `FORBIDDEN`, `NOT_FOUND`.
- Cleanup: `pending` uploads with `last_activity_at` older than 24 h, or `created_at` older than 7 days.
- Runtime deps of API code also go in `apps/worker/package.json`; versions pinned exactly (shared ones in the `catalog:`).
- Migrations import nothing from `src`; run `pnpm db:types` after each and commit `schema.ts`.
- Conventional Commits; each commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Someone else's private-file existence never leaks: every response for a deduplicated upload equals the fresh-upload response (Task 6 test `dedup answers like a fresh upload`).
2. A client that never calls `complete`, or calls it twice, or calls it with wrong ETags: the upload stays recoverable or ends `failed`, never half-created (Task 5 tests on idempotent `complete` and bad parts).
3. Zero-byte, exactly-one-part-size and one-byte-over-part-size files pick the right path (Task 5 `partPlan` unit tests).
4. A job retried after its transaction committed but before the reserved object was deleted does nothing and the orphan is swept by cleanup (Task 6 `idempotent job` test, Task 7 orphan test).
5. Uppercase or malformed SHA-256 from clients: normalized to lowercase hex or rejected with `INVALID_REQUEST` (Task 5 validation test).

---

### Task 1: Storage module, dev CORS, Garage in CI

**Files:**
- Create: `apps/api/src/modules/storage/{index.ts,storage.module.ts,storage-env.ts,blob-storage.ts,s3-blob-storage.ts,fs-blob-storage.ts,keys.ts}` and specs `storage-env.spec.ts`, `s3-blob-storage.spec.ts`, `fs-blob-storage.spec.ts`
- Create: `apps/api/src/s3-cors.ts` (CLI), script `s3:cors` in `apps/api/package.json` (`pnpm build && node dist/apps/api/src/s3-cors.js`) and root `package.json`
- Modify: root `infra:up` (append `&& pnpm s3:cors`), `infra/dev/check.sh` (CORS check), `infra/dev/env.sh` + `.env.example` (`S3_PUBLIC_ENDPOINT`, `UPLOAD_MAX_BYTES`), `apps/api/package.json` + `apps/worker/package.json` (aws-sdk deps), `apps/api/tsconfig.json`/`apps/worker` only if paths need it, `.github/workflows/ci.yml`

**Interfaces:**
- Produces:
  - `storageEnv(env?: NodeJS.ProcessEnv): StorageEnv` with `{ endpoint, publicEndpoint, region, bucket, accessKeyId, secretAccessKey, uploadMaxBytes: number }`; dev defaults only when `NODE_ENV` is `development`/`test` (same pattern as `mail-env.ts`); `publicEndpoint` defaults to `endpoint`.
  - `BLOB_STORAGE` injection token and `interface BlobStorage`:
    `presignPut(key: string, o: { contentLength: number; contentType: string; expiresIn: number }): Promise<string>`;
    `createMultipart(key: string, contentType: string): Promise<string>`;
    `presignPart(key: string, uploadId: string, partNumber: number, expiresIn: number): Promise<string>`;
    `completeMultipart(key: string, uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<void>`;
    `abortMultipart(key: string, uploadId: string): Promise<void>`;
    `head(key: string): Promise<{ size: number } | null>`;
    `read(key: string): Promise<Readable>`;
    `delete(key: string): Promise<void>` (no error when absent).
  - `S3BlobStorage` (presigns with a client built on `publicEndpoint`, everything else on `endpoint`; `forcePathStyle: true`); `FsBlobStorage(root: string)` implementing `head/read/delete` plus test helper `write(key, bytes: Uint8Array)`; presign/multipart methods throw `Error('not supported')`.
  - `blobKey(familyId: string, blobId: string): string`.
  - `StorageModule` (global: false) exporting `BLOB_STORAGE` and `STORAGE_ENV`.
  - `applyDevCors(env: StorageEnv, origins: string[]): Promise<void>` used by `s3-cors.ts` with origins `http://127.0.0.1:4200`, `http://localhost:4200`, `http://127.0.0.1:4300`, `http://localhost:4300`; methods `PUT`, `GET`, `HEAD`; allowed headers `*`; expose `ETag`.

- [ ] **Step 1: Write failing tests.** `storage-env.spec.ts`: dev defaults equal `infra/dev/env.sh` values; production without `S3_BUCKET` throws; `UPLOAD_MAX_BYTES` parses and rejects non-positive. `s3-blob-storage.spec.ts` (against Garage, random key prefix per run): `presignPut` URL accepts a `fetch` PUT of 5 bytes and `head` returns `{ size: 5 }`; multipart with two parts (5 MiB + 1 byte, S3 minimum part size) completes and `read` streams the concatenation; `abortMultipart` then `head` → `null`; `delete` twice does not throw; `head` of a missing key → `null`. `fs-blob-storage.spec.ts`: write/head/read/delete. `blobKey` returns the exact spec string.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- storage` → FAIL (modules missing).
- [ ] **Step 3: Implement** the files above; add the aws-sdk packages (exact versions) to the API and worker.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: CORS.** Implement `applyDevCors` (`PutBucketCorsCommand`) and `s3-cors.ts` (refuses unless `NODE_ENV` is `development`/`test`, like `db:roles --dev-login`); add `pnpm s3:cors` to `infra:up`; in `check.sh` add `check_cors` that sends an `OPTIONS` preflight with `Origin: http://localhost:4200` and `Access-Control-Request-Method: PUT` to `$S3_ENDPOINT/$S3_BUCKET/x` and expects `access-control-allow-origin`. Run `pnpm infra:up && pnpm infra:check` → all ok.
- [ ] **Step 6: CI.** In the `check` job, before `pnpm test`: `docker compose up -d --wait garage`, `sh infra/dev/garage-init.sh`, `NODE_ENV=development pnpm s3:cors`. (The `e2e` job gets Garage in A3, when the browser first uploads; nothing in A1's e2e touches S3.)
- [ ] **Step 7: Commit** `feat(api): S3 blob storage behind BlobStorage, dev bucket CORS`.

### Task 2: Archive tables, audit function

**Files:**
- Create: `apps/api/migrations/<ts>_archive_core.ts` (via `pnpm db:new archive_core`)
- Modify: `apps/api/src/database/schema.ts` (`pnpm db:types`)
- Create: `apps/api/src/modules/audit/audit.ts`, `audit.spec.ts`; modify `audit/index.ts`
- Create: `apps/api/src/database/archive-rls.spec.ts`

**Interfaces:**
- Produces tables (snake_case; Kysely sees camelCase):
  - `upload`: `id`, `family_id`, `owner_id uuid not null references "user"(id)`, `blob_id uuid not null`, `size bigint not null check (size > 0)`, `mime text not null`, `claimed_sha256 text not null check (claimed_sha256 ~ '^[0-9a-f]{64}$')`, `original_name text not null`, `multipart_upload_id text`, `part_size bigint not null`, `status text not null default 'pending' check (status in ('pending','verifying','done','failed'))`, `error_code text`, `asset_id uuid`, `created_at`, `updated_at`, `last_activity_at timestamptz not null default now()`. Index `(family_id, status, last_activity_at)`.
  - `blob`: `id`, `family_id`, `sha256 text not null` (same check), `size bigint not null`, `mime text not null`, `width int`, `height int`, `duration_ms int`, `storage_key text not null`, `created_at`. Unique `(family_id, sha256)`.
  - `asset`: `id`, `family_id`, `owner_id uuid references "user"(id) on delete set null`, `blob_id uuid not null references blob(id)`, `kind text not null check (kind in ('photo','video','document'))`, `original_name text not null`, `taken_at_local timestamp`, `taken_at_offset int` (minutes), `status text not null default 'processing' check (status in ('processing','ready','failed'))`, `visibility text not null default 'family' check (visibility in ('private','family'))`, `created_at`, `updated_at`, `deleted_at`. Indexes `(family_id, owner_id)`, `(family_id, blob_id)`; unique partial `(family_id, owner_id, blob_id) where deleted_at is null`.
  - `audit_event`: `id`, `family_id`, `actor_id uuid references "user"(id) on delete set null`, `action text not null`, `target_type text not null`, `target_id uuid`, `params jsonb not null default '{}'`, `at timestamptz not null default now()`. Index `(family_id, at)`.
  - All timestamps `timestamptz not null default now()`.
- `recordAuditEvent(trx: Transaction<DB>, e: { familyId: string; actorId: string | null; action: string; targetType: string; targetId: string | null; params?: Record<string, unknown> }): Promise<void>` exported from `apps/api/src/modules/audit/index.ts`.

- [ ] **Step 1: Write failing tests.** `archive-rls.spec.ts`, for each of the four tables: a row inserted in `FamilyDb.run` of family A is invisible in `run` of family B and outside `run`; an insert with family B's id inside A's `run` fails (`with check`). Also: second `blob` with the same `(family_id, sha256)` fails; second live `asset` for the same owner and blob fails, but succeeds after the first gets `deleted_at`. `audit.spec.ts`: `recordAuditEvent` inside `run` inserts one row with the given fields; rolled back with the transaction.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- archive-rls audit` → FAIL.
- [ ] **Step 3: Write the migration** (down drops in reverse order); `pnpm db:migrate && pnpm db:types`; implement `recordAuditEvent`.
- [ ] **Step 4: Run** the tests → PASS; also `pnpm --filter @swarm-keeper/api test -- migrations` (up/down round-trip) → PASS.
- [ ] **Step 5: Commit** `feat(api): upload, blob, asset and audit_event tables under family RLS`.

### Task 3: pg-boss in the jobs module

**Files:**
- Create: `apps/api/migrations/<ts>_pgboss.ts`; `apps/api/src/modules/jobs/{jobs.service.ts,jobs.service.spec.ts,jobs-options.ts}`; modify `jobs.module.ts`, `jobs/index.ts`, `apps/api/src/app.module.ts`, `apps/worker/src/worker.module.ts`; `apps/api/src/database/family-db.ts` (+ `SYSTEM_ACTOR`)
- Modify: `apps/api/package.json`, `apps/worker/package.json` (`pg-boss` exact)

**Interfaces:**
- Produces:
  - `JobsModule.forRoot({ worker: boolean })` (dynamic, global within the app); `AppModule` uses `worker: false`, `WorkerModule` uses `worker: true`.
  - `JobsService`: `send(trx: Transaction<DB>, name: string, data: object): Promise<void>` (enqueues through pg-boss's `db` option with an adapter `{ executeSql: (text, values) => trx.executeQuery(CompiledQuery.raw(text, values)) }`, so the job commits or rolls back with `trx`); `work<T>(name: string, handler: (data: T) => Promise<void>): Promise<void>` (worker only; throws if `worker: false`); `schedule(name: string, cron: string): Promise<void>` (worker only); `readonly isWorker: boolean`.
  - pg-boss is constructed with `DATABASE_URL`, `schema: 'pgboss'`, `migrate: false`; in the API process with supervision and scheduling off, in the worker on. Started on module init, stopped on shutdown.
  - `SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000'` exported from the database barrel: the `userId` for family work no user started (cleanup).
  - Queue names (constants in `apps/api/src/modules/assets/jobs.ts`, Task 6/7): `asset.verify-upload`, `upload.cleanup`.
- Migration `pgboss` (as owner): runs pg-boss's schema-construction SQL for schema `pgboss` (pg-boss exposes it as a static plan function; check the name in the pinned version), then `grant usage on schema pgboss`, `grant select, insert, update, delete on all tables in schema pgboss`, `grant usage, select on all sequences in schema pgboss`, `grant execute on all functions in schema pgboss` to `swarm_keeper_app`. **Verify** in the pinned version whether `createQueue` executes DDL (per-queue partitions/tables). If it does, the migration also creates both queues as the owner and the services never call `createQueue`; if not, `JobsService` creates queues on start. Down: `drop schema pgboss cascade`. Comment that a pg-boss upgrade changing its schema ships with our own migration.

- [ ] **Step 1: Write failing tests** (`jobs.service.spec.ts`, real test DB, app role): a worker-mode service starts with `migrate: false` without errors; `send` inside a `FamilyDb.run` that throws afterwards leaves no job; `send` inside a committed `run` produces a job that a registered `work` handler receives with the same data; `work` in API mode throws.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- jobs` → FAIL.
- [ ] **Step 3: Implement** migration, `db:types` (no public-schema change expected; commit if it changes), service, module, `SYSTEM_ACTOR`; update `AppModule`/`WorkerModule`.
- [ ] **Step 4: Run** the tests → PASS; `pnpm --filter @swarm-keeper/worker test` → PASS (bootstrap still starts and stops).
- [ ] **Step 5: Commit** `feat(api): pg-boss queue with its schema created by a migration`.

### Task 4: Membership check for jobs

**Files:**
- Create: `apps/api/src/modules/identity/member-can.ts`, `member-can.spec.ts`; modify `identity/index.ts`

**Interfaces:**
- Produces: `memberCan(db: Kysely<DB> | Transaction<DB>, familyId: string, userId: string, resource: Resource, action: string): Promise<boolean>` — reads the `member` row and checks the role with `roles[role].authorize` from `@swarm-keeper/permissions`; `false` for no row or a multi-role string. No 2FA rule (jobs are never admin actions).

- [ ] **Step 1: Failing tests:** member → `asset:create` true; viewer → false; removed member → false; member of another family → false.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- member-can` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(api): membership check usable outside HTTP`.

### Task 5: Upload routes (init, parts, complete, status)

**Files:**
- Create: `apps/api/src/modules/assets/{uploads.controller.ts,uploads.service.ts,upload-input.ts,part-plan.ts,jobs.ts,testing.ts}` and specs `part-plan.spec.ts`, `upload-input.spec.ts`, `uploads.spec.ts`, `uploads.security.spec.ts`; modify `assets.module.ts` (imports `StorageModule`), `assets/index.ts`
- Modify: `apps/api/src/modules/identity/require-permission.spec.ts` (drop the two upload security cases now living in `uploads.security.spec.ts`; rename its `/test/assets` placeholder route to `/test/read` guarded by `asset:read` for the remaining decorator tests)

**Interfaces:**
- Consumes: `BLOB_STORAGE`, `STORAGE_ENV`, `blobKey` (Task 1); tables (Task 2); `JobsService.send` (Task 3); `RequirePermission`, `Family`, `FamilyDb`.
- Produces:
  - `partPlan(size: number): { partSize: number; partCount: number }` — `partSize` = max(16 MiB, ceil(size / 10 000) rounded up to 1 MiB); `partCount = ceil(size / partSize)`; `partCount === 1` means a single PUT.
  - `parseUploadInput(body: unknown, maxBytes: number): UploadInput` with `{ size, mime, sha256 (lowercased), originalName }`; throws `BadRequestException({ code: 'INVALID_REQUEST', params: { field } })`, `UNSUPPORTED_MEDIA_TYPE` (415), `FILE_TOO_LARGE` (413, `{ max }`). `originalName`: non-empty, ≤ 255 chars, no `/` or NUL.
  - Routes (all `@RequirePermission('asset', 'create')`, `@Family() ctx`):
    - `POST /uploads` → `200 { status: 'exists', assetId }` or `201 { status: 'upload', uploadId, partSize, parts: { partNumber, url }[] }`.
    - `POST /uploads/:id/parts` `{ partNumbers: number[] }` → `200 { parts }`; bumps `last_activity_at`; only `pending` uploads of the caller, else 404.
    - `POST /uploads/:id/complete` `{ parts?: { partNumber, etag }[] }` → `202 { status: 'verifying' }`, or current `{ status, assetId?, errorCode? }` with 200 when already past `pending`.
    - `GET /uploads/:id` → `200 { status, assetId?, errorCode? }`; 404 when not the caller's.
  - `UploadsService.init(ctx, input)`, `.parts(ctx, id, partNumbers)`, `.complete(ctx, id, parts?)`, `.status(ctx, id)`.
  - Presigned URL lifetime: 6 hours (constant in `uploads.service.ts`).
  - `startArchiveApp()` in `assets/testing.ts`: like `startAuthApp` but imports `StorageModule`, `JobsModule.forRoot({ worker: false })`, `AssetsModule`, applies `configure-app` (global prefix + error filter).
- Flow notes: `init` runs the "exists" query in `run` (not deleted, blob `sha256` matches, `owner_id = ctx.userId or visibility = 'family'`), then (outside the transaction) `createMultipart` if `partCount > 1`, then inserts the upload with a fresh `blobId` (`uuidv7` from the `uuid` package or a DB default; builder's call) and presigns. `complete`: outside a transaction, `completeMultipart` (if multipart) and `head`; size mismatch or missing → 409 `UPLOAD_INCOMPLETE` (upload stays `pending`); then in one `run`: `status = 'verifying'`, `last_activity_at = now()`, `jobs.send(trx, 'asset.verify-upload', { familyId, userId, uploadId })`, guarded by `where status = 'pending'` so a concurrent second `complete` does not enqueue twice.

- [ ] **Step 1: Failing unit tests:** `partPlan(1)` → 1 part; `partPlan(16 MiB)` → 1 part; `partPlan(16 MiB + 1)` → 2 parts of 16 MiB; `partPlan(20 GiB)` → `partCount ≤ 10 000`. `parseUploadInput`: uppercase sha → lowercased; 63-char sha → `INVALID_REQUEST`/`sha256`; `size: 0` → `INVALID_REQUEST`/`size`; `application/pdf` → `UNSUPPORTED_MEDIA_TYPE`; `max + 1` → `FILE_TOO_LARGE` with `{ max }`.
- [ ] **Step 2: Failing integration tests** (`uploads.spec.ts`, Garage + test DB, member session): single-part upload: init → PUT bytes with `fetch` → complete → 202 and a pg-boss job row for `asset.verify-upload` with `{ familyId, userId, uploadId }`; multipart (17 MiB, two parts): parts PUT, complete with ETags → 202; complete twice → second answers 200 `{ status: 'verifying' }` and only one job exists; complete before PUT → 409 `UPLOAD_INCOMPLETE`, status still `pending`; complete with a wrong ETag → 409 `UPLOAD_INCOMPLETE`; `/parts` returns fresh URLs and bumps `last_activity_at`; another member's `GET /uploads/:id` → 404; init for a hash of an existing family asset → 200 `{ status: 'exists', assetId }` and no upload row created (seed the asset directly in `run`).
- [ ] **Step 3: Failing security tests** (`uploads.security.spec.ts`, never skipped): a viewer's `POST /uploads` → 403; a member's session pointed at another family → 403, and `GET /uploads/:id` of family A's upload from a family B member → 404; a member removed mid-session → 403 on the next call.
- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/api test -- part-plan upload-input uploads` → FAIL.
- [ ] **Step 5: Implement**, and trim `require-permission.spec.ts` as described.
- [ ] **Step 6: Run** `pnpm --filter @swarm-keeper/api test` → all PASS.
- [ ] **Step 7: Commit** `feat(api): upload routes with presigned single and multipart uploads`.

### Task 6: Verification job

**Files:**
- Create: `apps/api/src/modules/assets/{verify-upload.ts,verify-upload.spec.ts,upload-jobs.ts}`; modify `assets.module.ts`, `assets/index.ts`

**Interfaces:**
- Consumes: `BLOB_STORAGE`, tables, `recordAuditEvent`, `memberCan`, `FamilyDb`, `JobsService.work`.
- Produces:
  - `VerifyUpload.run(data: { familyId: string; userId: string; uploadId: string }): Promise<void>` implementing design "Verification job" steps 1–3, in this order inside the transaction: lock the upload row (`for update`), return if not `verifying`; `memberCan(trx, familyId, userId, 'asset', 'create')` false → `failed`/`FORBIDDEN`; hash ≠ claimed → `failed`/`HASH_MISMATCH`; find blob by `(family_id, sha256)` or insert it with the reserved id (`on conflict do nothing`, re-select); uploader's live asset on that blob → reuse its id, no audit; else insert asset (`kind` = `photo` for `image/*`, `video` for `video/*`) and `recordAuditEvent(trx, { action: 'asset.upload', targetType: 'asset', targetId, actorId: userId, params: {} })`; upload `done` with `asset_id`. Missing object at step 1 → `failed`/`UPLOAD_MISSING`. After commit, delete the reserved key unless the blob row's id equals the reserved id; failures logged only.
  - `UploadJobs` provider: on application bootstrap, if `jobs.isWorker`, `work('asset.verify-upload', d => verifyUpload.run(d))`.
  - Hashing streams `storage.read(key)` through `crypto.createHash('sha256')`.
- [ ] **Step 1: Failing tests** (`verify-upload.spec.ts`, Garage + test DB; helper uploads bytes via the routes and then calls `VerifyUpload.run` directly):
  - fresh bytes → upload `done`, one `blob` with the reserved id and correct `sha256`/`size`, one `asset` (`visibility = 'family'`, `status = 'processing'`, `kind = 'photo'`), one `audit_event` `asset.upload` with actor and target; object still in storage.
  - `dedup answers like a fresh upload`: member B uploads bytes equal to member A's asset → B gets a new asset on A's blob, B's reserved object is deleted, and the JSON from `GET /uploads/:id` has exactly the same keys and value types as for a fresh upload.
  - same member, same bytes, two pending uploads → one asset, both uploads `done` with that `assetId`, one audit event.
  - two members' concurrent `run` on the same new bytes (`Promise.all`) → one blob, two assets.
  - claimed hash wrong → `failed`/`HASH_MISMATCH`, object deleted, no blob/asset.
  - uploader demoted to viewer before the job → `failed`/`FORBIDDEN`, object deleted.
  - object deleted before the job → `failed`/`UPLOAD_MISSING`.
  - idempotent job: running `run` twice → the second is a no-op (same row counts).
  - through pg-boss: a worker-mode app (`JobsModule.forRoot({ worker: true })`) processes a job sent by `complete` and the upload reaches `done` (poll `GET /uploads/:id` up to 10 s).
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- verify-upload` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; full API suite → PASS.
- [ ] **Step 5: Commit** `feat(api): verify uploads by re-hashing and deduplicate per family`.

### Task 7: Cleanup job

**Files:**
- Create: `apps/api/src/modules/assets/{cleanup-uploads.ts,cleanup-uploads.spec.ts}`; modify `upload-jobs.ts`

**Interfaces:**
- Produces: `CleanupUploads.run(now: Date = new Date()): Promise<number>` (returns the number of uploads expired). Lists families with `select id from organization` (app role already has read grants), then per family `FamilyDb.run({ familyId, userId: SYSTEM_ACTOR })`: selects `pending` uploads with `last_activity_at < now - 24h or created_at < now - 7d`, marks them `failed`/`UPLOAD_EXPIRED`; after the transaction aborts their multipart uploads and deletes reserved keys (errors logged). Also sweeps orphans: for `done` or `failed` uploads updated in the last 8 days whose `blob_id` has no `blob` row, it deletes the reserved key (left behind when the post-commit delete failed). Deleting is idempotent, so no extra bookkeeping column.
  - `UploadJobs` (worker): `schedule('upload.cleanup', '17 3 * * *')` and `work('upload.cleanup', () => cleanup.run())`.
- [ ] **Step 1: Failing tests:** an upload with `last_activity_at` 25 h ago → `failed`/`UPLOAD_EXPIRED`, multipart aborted, object gone; one with `created_at` 8 days ago but `last_activity_at` 1 h ago → expired (hard cap); one with `created_at` 3 days ago and activity 1 h ago → untouched; a `done` deduplicated upload whose reserved object still exists → object deleted, the blob it points to untouched; a `verifying` upload 3 days old → untouched; uploads of two families both handled; return value counts them.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- cleanup-uploads` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(api): daily cleanup of abandoned uploads`.

### Task 8: Docs and full verification

**Files:**
- Modify: `docs/architecture/backend.md` (sections 3 and 5: `upload` table, server re-hash before dedup, `photo_meta` in A2, `tombstone` in A6, pg-boss schema by migration), `CLAUDE.md` (non-archive grants rule; `S3_PUBLIC_ENDPOINT`, `UPLOAD_MAX_BYTES`; `pnpm s3:cors` in `infra:up`; Garage needed by `pnpm test`), `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A1 row mentions pg-boss and verification; A2 no longer introduces pg-boss; mark A1 done after merge)

- [ ] **Step 1: Update the docs** as listed.
- [ ] **Step 2: Run** `pnpm lint && pnpm typecheck && pnpm build && pnpm test` → all green; `pnpm e2e` → green (unchanged suites still pass with pg-boss starting in the API).
- [ ] **Step 3: Manual smoke:** `NODE_ENV=development` API and worker running; with the seeded owner's bearer session, `curl` init → PUT → complete → `GET /uploads/:id` shows `done` within seconds.
- [ ] **Step 4: Commit** `docs: archive core in backend.md, CLAUDE.md and the roadmap`.
