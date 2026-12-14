# Archive core design (archive roadmap step A1)

December 14, 2026. Status: approved by the owner (December 14, 2026).

## Intent

The owner wants the family to start using the archive as early as possible (`docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`). A1 is the first archive step: a member's file goes from a client straight into S3-compatible storage, the server checks it, and it becomes an `asset` of the family, under RLS and with an `audit_event`. There is no web screen yet (A3) and no previews (A2); A1 is API, storage and worker plumbing, tested end to end at the API level.

Today:
- `FamilyDb.run`, `@Family()`, `@RequirePermission` and `enable_family_rls(table)` exist (7a) but no archive table uses them.
- Garage runs in `compose.yaml` with the bucket `swarm-keeper` and a dev key; `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` have dev defaults in `infra/dev/env.sh`. The API has no S3 client.
- `apps/worker` boots a Nest application context and waits for a signal; `apps/api/src/modules/jobs` is an empty module. There is no queue.
- The security tests "a viewer can't upload" and "another family's data is inaccessible" use a placeholder endpoint guarded by `@RequirePermission('asset', 'create')`.

## Scope

**Goals:**
- Tables `upload`, `blob`, `asset`, `audit_event`, each under `enable_family_rls` and accessed only through `FamilyDb.run`.
- `BlobStorage` interface with an S3 implementation (Garage in dev) and a filesystem implementation for unit tests.
- The upload protocol: init (with the "already exists" answer), presigned multipart parts (always multipart, see Upload protocol), `complete`, status.
- pg-boss in the API and the worker; `complete` enqueues a verification job in the same transaction.
- The verification job: recompute SHA-256 from storage, deduplicate per family, create the `asset`, write the `audit_event`.
- A daily cleanup job for abandoned uploads.
- CORS on the dev bucket so a browser can PUT to presigned URLs.
- The two placeholder-based security tests move to the real upload routes.

**Non-goals:** previews, EXIF, `photo_meta` (A2); `GET /assets/:id/thumb` (A2); web upload UI and OpenAPI client (A3); video transcoding (A4); delete, trash, private visibility, `tombstone` (A6); documents (A8); batch hash check and `/sync` (A9); quotas.

**Anti-goals:**
- Trusting the client's SHA-256 for deduplication. A member who names the hash of someone else's private file and uploads garbage must never get an asset pointing at that file's bytes.
- Any API answer that differs depending on whether someone else's private file has the same bytes.
- The API streaming file bytes through itself.
- Copying objects inside S3 to move them into place.

## Approaches

How the server learns that the uploaded bytes really have the claimed hash:

| | Approach | Trade-off |
| --- | --- | --- |
| **A (chosen by the owner)** | The server reads the object back and computes SHA-256 in a background job; the asset exists only after the check | Works the same for single PUT and multipart; the bytes are read once more (the A2 worker reads them anyway for metadata). Brings pg-boss forward from A2 into A1 |
| B | Storage verifies a signed `x-amz-checksum-sha256` | Simple for a single PUT, but multipart checksums are hashes of part hashes, not the file's SHA-256, so the dedup key would change; Garage support uncertain |
| C | Trust the client's hash | Dropped: breaks the private-file invariant |

## Decided by the owner

- The server verifies the hash by reading the object (approach A).
- pg-boss moves from A2 into A1.
- Until A6 every asset is `visibility = family`, and there is no delete (archive roadmap).

## Design

### Data model

All four tables carry `family_id` (FK to `organization.id`), get UUIDv7 ids by default, and call `select enable_family_rls('<table>')` right after `create table`. Columns follow `backend.md` section 5; what is new or specific here:

- **`upload`** — one upload attempt. `id`, `family_id`, `owner_id` (user), `blob_id` (reserved at init, see Keys), `size`, `mime`, `claimed_sha256`, `original_name`, `multipart_upload_id`, `part_size`, `status` (`pending` → `verifying` → `done` | `failed`), `error_code`, `asset_id` (set when done), `created_at`, `updated_at`, `last_activity_at` (set at init, bumped by `/parts` and `complete`). Not synced; a working table.
- **`blob`** — `id`, `family_id`, `sha256` (bytea or hex text, builder's call), `size`, `mime`, `width`, `height`, `duration` (null until A2), `storage_key`, `created_at`. Unique `(family_id, sha256)`; index on `family_id`.
- **`asset`** — `id`, `family_id`, `owner_id`, `blob_id`, `kind` (`photo` | `video` | `document`; A1 produces photo and video), `original_name`, `taken_at_local`, `taken_at_offset` (null until A2), `status` (`processing` | `ready` | `failed`; A1 leaves new assets `processing` for A2 to advance), `visibility` (`private` | `family`, default `family`), `created_at`, `updated_at`, `deleted_at`. Indexes on `(family_id, owner_id)` and `(family_id, blob_id)`; partial unique `(family_id, owner_id, blob_id) where deleted_at is null`, so one owner never holds two live assets of the same bytes.
- **`audit_event`** — `id`, `family_id`, `actor_id`, `action` (text code, e.g. `asset.upload`), `target_type`, `target_id`, `params` (jsonb), `at`.

The `asset` RLS policy stays the family policy only; the private-visibility rule is enforced in services in A6 (when private assets first exist), not in A1.

### Keys

`families/{familyId}/blobs/{blobId}/original`, per `backend.md` section 2. The `blobId` is generated at init and stored in `upload.blob_id`, and the client uploads straight to the final key. If verification finds an existing `blob` with the same hash, the new `asset` points to that blob and the freshly uploaded object is deleted; no S3 copy ever happens. If the hash is new, the `blob` row is inserted with the reserved id.

### Upload protocol

All routes are under `/api/v1`, require a session, `@RequirePermission('asset', 'create')`, and run in `FamilyDb.run` with the `@Family()` context. Errors are `{ code, params }`.

1. **`POST /uploads`** `{ size, mime, sha256, originalName }`.
   - Validation: `mime` must be `image/*` or `video/*` (`UNSUPPORTED_MEDIA_TYPE`); `0 < size ≤ UPLOAD_MAX_BYTES` (`FILE_TOO_LARGE`, params `{ max }`); `sha256` is 64 hex chars.
   - "Already exists": if an asset that is not deleted, whose blob has this `sha256`, is either the caller's own or `visibility = family`, answer `200 { status: 'exists', assetId }` and create nothing. This trusts the claimed hash, which is safe: the answer only names an asset the caller can already read.
   - Otherwise create an `upload` row (`pending`) and answer `201 { status: 'upload', uploadId, partSize, parts: [{ partNumber, url }] }`. Every upload is an S3 multipart upload with one presigned URL per part, even a file of one part. **Changed after the final review:** a presigned single PUT stayed valid for hours after verification, so a member could overwrite a verified original that other assets share; completing a multipart upload kills all its part URLs. A single part is also the last part, so the 5 MiB minimum does not apply.
   - Part size is a constant chosen by the server (builder's call, e.g. 16 MiB, adjusted upward so the part count stays ≤ 10 000). Presigned URLs live for a configurable time (builder's call, hours, not minutes: a slow connection must finish a part).
2. The client PUTs bytes directly to storage.
3. **`POST /uploads/:id/parts`** `{ partNumbers }` → fresh presigned URLs for those parts, for resuming after the URLs expired. Only for `pending` uploads of the caller.
4. **`POST /uploads/:id/complete`** `{ parts: [{ partNumber, etag }] }` (every part 1..n exactly once, else `INVALID_REQUEST`). The server completes the multipart upload, checks with a HEAD that the object exists and its size equals `upload.size` (`UPLOAD_INCOMPLETE` otherwise; the upload stays `pending` so the client can retry, unless the multipart upload was already assembled with the wrong size, which no retry can fix: then it ends `failed`/`UPLOAD_INCOMPLETE` and the object is deleted), sets `status = verifying`, and enqueues the verification job **in the same transaction**. Answers `202 { status: 'verifying' }`. Idempotent: calling it on a `verifying` or `done` upload answers its current status.
5. **`GET /uploads/:id`** → `{ status, assetId?, errorCode? }`. Only the upload's owner sees it.

Only the upload's owner may call 3–5; anyone else gets `404` (the row is in their family but not theirs; the service checks `owner_id`).

### Verification job

pg-boss job `asset.verify-upload` with `{ familyId, userId, uploadId }`. The handler:

1. Streams the object from storage and computes SHA-256 (no `FamilyDb` transaction held open while reading).
2. In one `FamilyDb.run({ familyId, userId })` transaction:
   - Re-check the uploader: they must still be a member of the family with `asset:create` (the same check as `@RequirePermission`, against the `member` row). If not, the upload becomes `failed` with `FORBIDDEN` and the reserved object is deleted. A member removed or demoted to viewer between `complete` and the job never ends up owning a new asset.
   - Hash ≠ `claimed_sha256`: upload `failed`, `error_code = HASH_MISMATCH`; the object is deleted after the transaction.
   - Hash matches and a `blob` `(family_id, sha256)` exists: create the `asset` pointing to it; mark the reserved object for deletion.
   - Hash matches and no blob: insert the `blob` with the reserved id (`on conflict (family_id, sha256) do nothing`; if a concurrent job won the race, re-select and treat as the previous case).
   - If the uploader already has a live asset on that blob (same person uploaded the same bytes twice, e.g. a retried init or two tabs), create nothing new: the upload becomes `done` with that `assetId`, and no `audit_event` is written. This looks only at the uploader's own assets, so it reveals nothing about other people's files. The partial unique index backs it against races (on conflict, re-select the existing asset).
   - Otherwise create the `asset` (`owner_id = userId`, `visibility = family`, `status = processing`, `kind` from the MIME), write `audit_event` `asset.upload` (actor `userId`, target the asset), set the upload to `done` with `asset_id`.
3. After commit, delete the reserved object if it is not the blob's object. A failed delete is logged and left for the cleanup job; it never fails the job.

The handler is idempotent: if the upload is already `done` or `failed`, it does nothing. Retries: 8 with backoff, and a 2-hour expiry per attempt (enough to hash 20 GiB on slow storage). An upload still `verifying` 24 hours after its last activity is failed by the cleanup job with `VERIFY_FAILED`, and its object is removed unless a blob owns it. A missing object (deleted by cleanup) ends as `failed` with `UPLOAD_MISSING`.

The API answers for a deduplicated upload and a fresh one are identical (`done`, `assetId`), whoever owns the other copy.

### pg-boss

- pg-boss creates and migrates its own schema at start by default, but the app role has no DDL. So a Kysely migration (run as the owner) creates pg-boss's schema from the SQL pg-boss exposes for that purpose, and grants `swarm_keeper_app` what it needs on it; the API and worker start pg-boss with its own migration disabled. A later pg-boss upgrade that changes its schema ships with a migration of ours. The builder checks the exact API names against the pinned pg-boss version.
- pg-boss tables are not archive tables: no `family_id`, no RLS. This is the first non-archive grant; `CLAUDE.md` gets the rule "non-archive tables grant explicitly to `swarm_keeper_app` in their migration" (a carried 7a item).
- Enqueueing inside the `complete` transaction uses pg-boss's support for an external database executor, so the job and the status change commit together.
- `apps/api/src/modules/jobs` owns the pg-boss instance, exposes `send` and handler registration through its `index.ts`. The API process only sends; the worker process registers handlers and works jobs. Tests call the handler directly and may also run a real pg-boss against the test database.

### Cleanup job

A pg-boss schedule (daily) `upload.cleanup`: uploads `pending` whose `last_activity_at` is more than 24 hours old, or whose `created_at` is more than 7 days old (a hard cap, so an upload can't be kept alive forever), abort their multipart upload (if any), delete the reserved object if present, and become `failed` with `UPLOAD_EXPIRED`. Upload rows are kept for now (a later step may purge old ones). It runs per family through `FamilyDb.run` (it lists families via the operator-side query that `family:list` already uses, or another non-RLS path; builder's call).

### BlobStorage

`apps/api/src/modules/assets` (or a `storage` module; builder's call, Sheriff rules apply) defines:

```ts
interface BlobStorage {
  presignPut(key, { contentLength, contentType, expiresIn }): Promise<string>;
  createMultipart(key, contentType): Promise<string>;            // upload id
  presignPart(key, uploadId, partNumber, expiresIn): Promise<string>;
  completeMultipart(key, uploadId, parts): Promise<void>;
  abortMultipart(key, uploadId): Promise<void>;
  head(key): Promise<{ size: number } | null>;
  read(key): Promise<Readable>;
  delete(key): Promise<void>;
}
```

The S3 implementation uses `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` with `forcePathStyle` (Garage). New settings: `UPLOAD_MAX_BYTES` (default 20 GiB) and, if the browser-facing endpoint differs from the API's, `S3_PUBLIC_ENDPOINT` (default `S3_ENDPOINT`) for presigned URLs. Both get dev defaults and `.env.example` entries; the S3 dependencies also go into `apps/worker/package.json`. The filesystem implementation serves unit tests; presigned URLs there are not used by tests that need real PUTs, which run against Garage.

### Dev infrastructure

`infra/dev/garage-init.sh` sets bucket CORS allowing `PUT` and `GET` from `http://127.0.0.1:4200`, `http://localhost:4200` and the e2e web port `4300`, exposing `ETag` (the client needs it for `complete`). `pnpm infra:check` checks that the CORS rule is present.

CI: the `check` and `e2e` jobs in `.github/workflows/ci.yml` start Postgres and Mailpit only. A1 adds Garage to both, with the same bootstrap as `garage-init.sh` (layout, key, bucket, CORS), so the integration tests run against the same S3 server as development; lint forbids skipping them when S3 is absent. How Garage is started in CI (a `docker run` step plus the init script, or a service container plus a bootstrap step) is the builder's call.

### Tests

- Integration (real Postgres and Garage, `swarm_keeper_test`): one-part and multipart uploads end to end, the part URL dead after `complete`, a partial parts list refused, calling the verification handler; "exists" for an own and a family asset; hash mismatch; size mismatch at `complete`; idempotent `complete` and job; concurrent uploads of the same new bytes by two members end with one blob and two assets; the same member uploading the same bytes twice (two pending uploads) ends with one asset and both uploads `done` with its id; a member demoted to viewer between `complete` and the job gets `failed`/`FORBIDDEN`; cleanup spares an old upload with recent activity and aborts one past the 7-day cap; a third user's upload of bytes equal to another member's asset gets the same responses as a fresh upload (in A1 all assets are family, so the test pins the response shape; the private case is re-tested in A6); `audit_event` written in the same transaction; another family can't see `upload`, `blob`, `asset`, `audit_event` rows (RLS, via `FamilyDb.run` with the other family's context, and via the routes).
- The never-skipped tests "a viewer can't upload" and "another family's data is inaccessible" use `POST /uploads` and `GET /uploads/:id`; the placeholder endpoint is removed.
- Unit: validation, part-size calculation, the cleanup selection.

## Docs updated in the same change

- `backend.md`: the `upload` table, the verification step in section 3 (hash recomputed by the server before dedup), `photo_meta` and `tombstone` arriving later, pg-boss schema created by a migration.
- `CLAUDE.md`: non-archive table grants; new env vars; Garage CORS.
- Archive roadmap: A1 table row mentions pg-boss and the verification job; A2 no longer introduces pg-boss.

## Left to the builder

Part size and presigned URL lifetime; hex vs bytea for hashes; module placement of `BlobStorage` within Sheriff rules; pg-boss retry settings and version (latest, pinned exactly); how the cleanup job enumerates families; HTTP status codes beyond those stated.
