# Backend architecture

Created November 19, 2026; updated November 21, 2026 (Better Auth, API contract, languages, review outcomes).

**Product: Swarm Keeper** — a family archive for photos and documents (Angular web app plus a separate native mobile app).

Recommendation: a TypeScript modular monolith, separate workers for heavy processing, PostgreSQL for metadata and S3-compatible storage for the files themselves. Version 1 stores photos and documents with access for the whole family.

## Component diagram

Files bypass the API: clients upload them straight to storage.

```mermaid
flowchart TD
    C["Clients<br/>Angular web, mobile app with auto-upload"]
    API["API<br/>NestJS modular monolith<br/>Better Auth, presigned URLs"]
    S3["Object storage<br/>S3-compatible: originals and previews"]
    PG["PostgreSQL<br/>data, sessions, queue,<br/>full-text search, RLS"]
    W["Workers<br/>EXIF, previews, video, OCR"]
    C -->|cookie or bearer| API
    C -.->|direct upload| S3
    API --> S3
    API --> PG
    W <--> PG
    W <--> S3
```

Clients sign in through Better Auth inside the API (cookie on the web, bearer token in the mobile app) and upload files directly to storage. Workers take jobs from a queue in PostgreSQL and write previews back to storage.

## 1. Overall shape: modular monolith plus workers

One repository (pnpm workspaces) and one API process (NestJS on Express, TypeScript) with clear modules inside: `identity` (families, members, roles), `assets` (files), `albums`, `documents`, `search`, `audit`, `jobs`.

Each module owns its tables, and modules talk to each other only through service interfaces, never through each other's tables. The same code runs as a second process in worker mode. If a module ever needs to become its own service, the boundaries are already in place.

## 2. Storage: bytes separate from metadata

- **Files live only in S3-compatible storage** — never in the database and never on local disk at a hard-coded path. Put them behind a `BlobStorage` interface: MinIO or Garage in dev, any S3-compatible provider in production (Hetzner, Backblaze B2, Cloudflare R2), the local filesystem for tests.
- **Keys don't depend on file names:** `families/{familyId}/blobs/{blobId}/original`, next to it `.../thumb_256.webp`, `.../thumb_512.webp`, `.../preview_1440.webp`, `.../video_720.mp4`. The original file name is stored only in `asset` metadata.
- **Originals are immutable.** Rotation, cropping and date fixes are metadata on top of the original. Derived files (previews etc.) can be regenerated at any time.
- **Bytes separate from records.** A file is stored once per family in `blob` (unique on `(family_id, sha256)`), and `asset` is one owner's record pointing to a `blob`. SHA-256 gives deduplication, integrity checks and fast sync from mobile devices. The "already exists" check looks only at the user's own files and the family's shared files. If the same bytes exist only in someone else's private file, the client still uploads the file, and after `complete` the server links the new `asset` to the existing `blob` and deletes the copy: the API response never reveals that someone already has this file. A `blob` is deleted when no `asset` references it.

## 3. Upload

Files go from the client straight to storage via presigned URLs; the API only registers and finalizes the upload.

1. The client tells the API: "I want to upload a file; here are its size, MIME type and SHA-256."
2. The API answers "this file already exists" (among the user's own or the family's shared files) or issues presigned part URLs. Every upload is multipart, even a one-part file: parts upload independently and resume after a dropped connection, and completing the upload kills every part URL, so no one can overwrite an original after it was verified.
3. The client uploads the file **directly to storage**, so the API never streams gigabytes through itself.
4. The client calls `complete`. The API checks the object's size, marks the upload `verifying` and, in the same transaction, enqueues the verification job.
5. The worker reads the object back and computes its SHA-256 itself: the client's hash is never trusted to link anyone to existing bytes. A mismatch fails the upload. Otherwise the bytes become a `blob` (or, if the family already has them, the new `asset` points to that blob and the uploaded copy is deleted) and the `asset` is created with an `audit_event`. The answer is the same whether or not someone else's private file had the same bytes. The worker also re-checks that the uploader may still upload.

**Documents (A8a).** Init accepts `application/pdf` besides `image/*` and `video/*`, and an optional `kind`. A PDF is always a document; an image becomes one with `kind: document`; a video never can (`UNSUPPORTED_MEDIA_TYPE`). The upload keeps its kind, and verification creates the asset with it, plus a `document_meta` row titled after the file name. A document upload answers `exists` only for the caller's own assets (`exists` carries the asset's `kind`, so the client can offer to turn the caller's own photo into a document). Any other match goes ahead, and the caller ends up with their own document on the family's existing blob.

Routes (A1): `POST /uploads` (init; `exists` or presigned URLs, one per part), `POST /uploads/:id/parts` (fresh URLs for a resumed upload), `POST /uploads/:id/complete`, `GET /uploads/:id` (status, then `assetId`). The object goes straight to its final key, `families/{familyId}/blobs/{blobId}/original`, with the blob id reserved at init, so nothing is ever copied inside the bucket. A nightly job expires uploads idle for 24 hours or pending for 7 days, fails uploads still verifying a day after their last activity (verification retries 8 times with backoff), and removes their bytes. Presigned URLs carry `S3_PUBLIC_ENDPOINT` (default `S3_ENDPOINT`); files over `UPLOAD_MAX_BYTES` (default 20 GiB) are refused.

Design for mobile auto-upload from day one: an endpoint "here is a batch of hashes, which ones don't you have?" and a sync endpoint "everything that changed after cursor X".

## 4. Worker processing

- **Queue** — pg-boss, right inside PostgreSQL: one component fewer, and jobs are enqueued in the same transaction as the asset record. You can move to BullMQ with Redis later if performance requires it. Its schema (`pgboss`) is created by our migration, as the owner, and the API and worker start pg-boss with `migrate: false`, since the application role has no DDL rights; a pg-boss upgrade that changes the schema comes with a migration of ours. The API only sends jobs; the worker works and schedules them.
- **Pipeline:** EXIF and metadata (exiftool), 256, 512 and 1440 px previews (sharp/libvips), HEIC conversion, video (ffmpeg), a first-page preview for PDFs (pdf.js with `@napi-rs/canvas`, in a worker thread terminated after 60 s; encrypted or broken PDFs fail with `PDF_ENCRYPTED` / `PDF_UNREADABLE` and still download; A8a), and OCR for documents (rus+eng, `tesseract.js`, A8b). Derived files are computed once per `blob`.
- **Processing a blob (A2).** Verification queues `asset.process-blob` when it stores new bytes; the job runs per blob as the system actor, at most two at a time per worker (a decoded image is held in memory).
  - Metadata comes from exiftool through `exiftool-vendored`, which bundles exiftool and runs it on the system **perl** (the worker needs perl at runtime). Capture time is taken from the tags' own text, in order `SubSecDateTimeOriginal`/`DateTimeOriginal` (offset from `OffsetTimeOriginal`), then `CreateDate`; for video the QuickTime `CreationDate` (it carries a zone), then `CreateDate`, which is UTC (offset 0). An offset is stored only when the file states one; zones are never inferred (not from GPS, not from the server).
  - Previews are WebP without metadata: `thumb_256` and `thumb_512` by height (the timeline lays out rows by height; width capped at 4× the height, centre crop), `preview_1440` by the longest side, never upscaled, upright by EXIF orientation.
  - Formats: what sharp reads (JPEG, PNG, WebP, AVIF, TIFF, the first frame of a GIF); HEIC/HEIF through a `HeifDecoder`, today libheif compiled to WebAssembly (`libheif-js`: no OS packages, slower than native; step A5 may swap in a native one); camera RAW (DNG, CR2, CR3, NEF, ARW, RAF, ORF, RW2…) from the JPEG it embeds, turned by the RAW's orientation when the JPEG states none; AVIF goes to sharp even though it shares the HEIF container. SVG is refused at upload. Images over 100 MP fail. A video's dimensions follow its track rotation (a phone held upright is portrait). The WebAssembly decode is synchronous and holds the worker's event loop for seconds on a large photo, and its memory is not returned: a native decoder or a worker thread pool is the A5 remedy.
  - **Video (A4).** ffmpeg comes from the npm package `ffmpeg-static` (a static GPL build downloaded by `pnpm install`; `FFMPEG_PATH` names another binary, e.g. a system one in the deployment image). `asset.process-blob` takes one upright frame at `min(1 s, duration / 2)` as the poster and renders the three previews from it as for a photo, so the asset becomes ready as fast as a photo; the blob keeps the dimensions its metadata gives. In the same transaction it queues `asset.transcode-video`, a queue of its own worked one at a time per worker (`retryLimit` 3, expiry 6 h) so photos never wait behind a film. That job streams the original to a temporary file and writes `video_720.mp4`: H.264 (`libx264 -preset veryfast -crf 23`, yuv420p), AAC 128 kb/s when the source has audio, `+faststart`, the shorter side at most 720 px, never upscaled, even sizes, rotation applied. It is uploaded by streaming (`BlobStorage.putStream`, multipart through `@aws-sdk/lib-storage`). A video ffmpeg cannot decode records `blob.video_error` (`CORRUPT_FILE`, or `PROCESSING_FAILED` after the last attempt) and stays ready with its poster: the viewer offers the original instead. A ready video without a poster (processed before A4) gets one from the same job. The nightly cleanup queues the job for ready videos with no rendition, no recorded error and no waiting or running job.
  - A file that can never be decoded fails at once (`UNSUPPORTED_FORMAT`, `CORRUPT_FILE`) and is not retried; other errors are retried with backoff, and the last attempt fails the blob with `PROCESSING_FAILED`. The nightly cleanup queues again a blob still unprocessed a day after it was stored, unless a job for it still waits or runs, and fails it (`PROCESSING_FAILED`) after three days, which covers a file that crashes the worker itself.
  - Verification reads the blob `FOR SHARE`, and processing settles it `FOR UPDATE`: an asset added to the same bytes while they settle takes the settled state.
- **Jobs are idempotent:** re-running one breaks nothing, and after a failure the state is visible in the asset status.
- ML (faces, CLIP semantic search) can later move to a separate Python service that takes jobs from the same queue.

## 5. Data model (core)

Every archive table carries `family_id` — the Better Auth `organization.id`. IDs are UUIDv7, defaulted in the database with PostgreSQL 18's `uuidv7()`.

Columns are snake_case in the database; code sees them as camelCase through Kysely's `CamelCasePlugin`.

| Table | Key fields | Purpose |
| --- | --- | --- |
| `user`, `session`, `account`, `organization`, `member`, `invitation` | Better Auth tables; `session.activeOrganizationId`, `member.role`; our fields `user.locale`, `user.uiSize`, `invitation.locale`, `invitation.uiSize` | Users, sessions, families (organizations), roles owner / admin / member / viewer, interface language and size |
| `person` | `name`, `created_by`, `updated_at`; a link to `user` later | A family member, not necessarily a user (grandma, great-grandfather, a child), named on documents (A8a); also useful for people in photos and a future family tree |
| `blob` | `sha256`, `size`, `mime`, `width`, `height` (as displayed), `duration_ms`, `processing_status` (pending / ready / failed), `processing_error`, `video_error` (a video whose 720p rendition could not be made), `page_count` (PDFs) | File bytes, stored once per family; width and height drive the timeline layout |
| `blob_derivative` | `kind` (`thumb_256`, `thumb_512`, `preview_1440`, `video_720`), `storage_key`, `mime`, `size`, `width`, `height`; unique per blob and kind | Previews and transcodes |
| `asset` | `owner_id`, `blob_id`, `kind` (photo / video / document), `original_name`, `taken_at_local`, `taken_at_offset`, `file_modified_at`, `status` (processing / ready / failed), `visibility` (private / family), `updated_at`, `deleted_at`, `deleted_by` | One owner's record of a file; `deleted_at` set means it is in the trash |
| `upload` | `owner_id`, reserved `blob_id`, `size`, `mime`, `claimed_sha256`, `multipart_upload_id`, `file_modified_at`, `kind` (photo / video / document; null on uploads older than A8a, which follow the MIME type), `status` (pending / verifying / done / failed), `error_code`, `asset_id`, `last_activity_at` | One upload attempt; a working table, not synced |
| `photo_meta` | one row per processed blob, photo or video: camera make and model, lens, GPS, orientation, `taken_at_local`, `taken_at_offset`, `raw` (a few EXIF tags) | What the bytes say; an owner's edits go on `asset`, which gets the capture time when processing finishes |
| `document_meta` | `asset_id` (primary key), `title`, `document_date` (optional, the date on the paper), `updated_at`; A8b adds the extracted text | A document's description. What kind of paper it is goes in tags, typed by people and never translated (A8a replaced the fixed type list); number and expiry are not kept |
| `album` | `author_id`, `title`, `visibility` (private / family), `cover_asset_id` (the chosen cover, null for automatic), `hidden_with_member_at`, `updated_at` | A family album, or its author's private one; hidden while its author is no longer a member (A7) |
| `album_asset` | `album_id`, `asset_id`, `added_by`, `added_at`, `updated_at`; unique per album and asset | A photo or video in an album, and who added it; goes with the asset when it is purged |
| `tag`, `asset_tag`, `asset_person` | `tag.name` unique per family whatever the case (the first spelling stays); links keyed by `(asset_id, tag_id)` and `(asset_id, person_id)`, removed with the asset | Tags and people on any asset; in A8a only documents show them. A tag is listed to a member only while a live asset they see carries it |
| `favorite` | `user_id`, `asset_id` | Personal favorites: each member has their own |
| `audit_event` | `family_id`, `actor_id`, `action`, `target_type`, `target_id`, `params`, `at` | Activity log: written from v1, the viewing screen comes later |
| `tombstone` | `family_id`, `entity_type` (`asset`, `album`, `album_asset`, `person`), `entity_id`, `deleted_at` | Permanent deletions, for native client sync: every purge writes one in its transaction (A6a); deleting an album or taking a photo out of one writes one too (A7), and so does deleting a person (A8a). Tags and people on an asset travel in the asset's record: changing them bumps `asset.updated_at` |
| `orphan_object` | `family_id`, `storage_key`, `created_at` | Storage keys whose rows are gone: written in the purge's transaction, deleted from S3 after it commits, and retried nightly while S3 refuses |

Synced tables (`asset`, `album`, `album_asset`, `person`, `favorite`…) carry `updated_at`, and a permanent deletion leaves a row in `tombstone`. `taken_at_local` and `taken_at_offset` are stored separately because EXIF often has no time zone (section 7); `taken_at_local` is a `timestamp` without zone, and the API reads it as text, never shifted by the server's zone. A file with no capture time (a screenshot) keeps it null; `file_modified_at`, sent by the client at upload init, is the fallback, and the timeline sorts by the generated column `asset.sort_at` = `date_trunc('milliseconds', coalesce(taken_at_local, file_modified_at at UTC, created_at at UTC))`, newest first, then `id` descending. The partial index `asset_family_timeline_idx` on `(family_id, sort_at desc, id desc)` for live photos and videos serves the timeline pages without a sort.

**Storage usage.** A family's usage is `sum(blob.size)` plus `sum(blob_derivative.size)` over its rows. Each stored object is counted once, so the figure matches what the bucket holds: deduplicated bytes, and items in the trash until they are purged. Derivatives are reported as a separate figure, since they can be regenerated. Both tables are indexed on `family_id`. A `SUM` query is enough for a few families; when quotas arrive, a per-family counter is kept in the same transaction as blob inserts and deletes.

## 6. Access and security

- **Authentication is the Better Auth library inside the API**, with no separate IdP. Its plugins provide passkeys, 2FA, invitations and roles; a family is an organization. The web app uses an httpOnly cookie, the mobile app a bearer token. Sign-up is by invitation only. Details: [authentication.md](authentication.md).
- **Authorization** lives in the service layer (roles from the organization plugin), plus `family_id` in every table and PostgreSQL Row-Level Security as a second line of defense against bugs.
- **Database roles.** RLS does nothing for a superuser or a `BYPASSRLS` role, so the API never connects as the schema owner:
  - The schema owner runs migrations and codegen (`DATABASE_OWNER_URL`). Migrations never create roles: on managed Postgres the owner usually lacks `CREATEROLE`.
  - The group role `swarm_keeper_app` (`NOLOGIN NOSUPERUSER NOBYPASSRLS`, owns nothing, no DDL) gets data access through grants in migrations: one migration for the tables that existed when it was written, and each later table grants for itself. There are no default privileges: they only cover tables created later by the same role.
  - The API, the worker and the CLI connect as a login role in that group (`DATABASE_URL`).
  - Family work runs in `FamilyDb.run(ctx, trx => …)`: one transaction that sets `app.family_id` and `app.user_id` with `set_config(…, true)`. The `family_isolation` policy (installed by `enable_family_rls('<table>')` in each archive table's migration) shows and accepts only rows of `app.family_id`; outside `run` the setting is empty and nothing matches. The context comes from the verified `member` row, never from `session.activeOrganizationId` alone.
  - The API and the worker refuse to start as a role that is a superuser or bypasses RLS (in development they only warn).
  - Setting up a server: run `pnpm db:roles` once per cluster with `DATABASE_ADMIN_URL` pointing at a role with `CREATEROLE` (it creates the group; without that variable it uses `DATABASE_OWNER_URL`), create the login with `create role <login> login password '…' in role swarm_keeper_app`, then run `pnpm db:migrate` as the owner. In development `pnpm infra:up` does this with `pnpm db:roles --dev-login`, which also creates the login `swarm_app` (password `swarm_app`); the command refuses `--dev-login` in production or for a cluster that is not on this machine.
- **Files are served via short-lived presigned GET URLs** or via an API proxy that supports Range requests (for video). There must be no direct public links to the bucket.
- **Trash:** soft delete (`deleted_at`, `deleted_by`); deleted items are kept for 30 days, then a job deletes them permanently — together with the `blob` if nothing else references it. In a family archive, accidental deletion is the most likely way to lose data. As built (A6a):
  - `asset:delete` moves one's own assets to the trash and restores them; `asset:manage` (owner, admin) does the same for the family's shared assets of others. A private asset is its owner's alone. A batch is all or nothing (at most 500 ids): one asset the caller may not delete fails the whole request.
  - Who sees an asset (`visibility`, A6b) is changed by its owner only, whatever the role: an admin may delete a member's family asset but never hides it from the family or sees a private one. A new upload is `private` until its owner shows it to the family; assets uploaded before A6b stayed `family`.
  - The trash a caller sees is their own deleted assets plus, with `asset:manage`, the family's deleted shared ones. Delete forever and Empty trash need `archive:purge-trash` (owner, admin) and reach only that visible trash.
  - Every permanent delete goes through one purge: in a transaction it locks the blobs, deletes the assets, writes a `tombstone` and an `asset.purge` audit event per asset, and, for a blob no asset uses any more (live or trashed, any member), deletes its rows and parks its object keys in `orphan_object`; after the commit the keys are deleted from S3, and a key S3 refuses stays for the next try. A processing or transcoding job whose blob was purged meanwhile parks what it rendered instead of writing rows.
  - The nightly job `trash.purge` (03:47 UTC) purges assets deleted more than 30 days ago, 500 at a time per family, as the system actor, and retries every family's `orphan_object` keys.
  - Restoring an asset whose owner already has the same bytes live drops the trashed copy (reported as `alreadyLive`); uploading a file that is in the uploader's trash purges the trashed copy, so an owner never holds the same bytes twice.
- **A member leaving (A6c).** When someone leaves the family or is removed, their shared files stay with the family: they are still shown as the author, and admins and owners can edit and delete those files. Their live private files go to a hidden trash in the same transaction: `deleted_at`, `deleted_by` (who removed them, or themselves) and `asset.trashed_with_member = true`, with an `asset.delete` audit event each; nobody can see them there (private files are their owner's alone), and the nightly purge erases them 30 days later like any trash item. Private files the person had already trashed keep their own clock and are not marked. The `member` row is deleted, and their sessions that had the family active let go of it. After the commit the person gets an email in their language naming the family and the date their private files will be erased, and how to get them back (be invited again); it never says whether they had any. If the person comes back (accepts a new invitation), Better Auth's `afterAcceptInvitation` hook restores their marked files with an `asset.restore` event each; one whose owner already has the same bytes live stays in the trash, unmarked. The nightly purge first restores marked files of owners who are members again, so a failed hook never costs them. **Not yet:** downloading those private files from the email without rejoining (required, with the archive export). If the account is deleted entirely, `owner_id` is set to null and the author is shown as "former member".
- **Activity log.** Uploads, deletions, restores, metadata edits, invitations and role changes write an `audit_event` in the same transaction. A log screen for admins and owners comes later. **Privacy rule for that screen and any API that lists events:** an event about a private asset is shown only to that asset's owner; member events (`member.role`, `member.remove`, `member.leave`) carry the role only, never a count of private files.

## 7. Decide now (expensive to change later)

1. **Encryption: server-side now, E2E later.** This is the main fork. With E2E the server can't build previews, run OCR or search; everything moves to the client and the architecture is completely different. Decided November 21, 2026: server-side encryption (SSE) plus encrypted backups; E2E later only for a separate "vault" category (passports and similar).
2. **Multi-tenancy via `family_id`** from day one: one installation serves several families, created by the operator (see [authentication.md](authentication.md), "Operator").
3. **UUIDv7** IDs: time-sortable and generated on the client for offline uploads.
4. **Capture time.** EXIF often lacks a time zone, so store local time and offset separately, not just a `timestamptz`.
5. **Open export format:** originals plus JSON or XMP sidecars with metadata. The archive must outlive the app.
6. **Backups:** PostgreSQL via pgBackRest (WAL + full), bucket replicated to another provider, and restores tested regularly.

## 8. Not at the start, and the final stack

Not needed at the start: microservices, Kubernetes, Elasticsearch (PostgreSQL full-text search and pg_trgm are enough, pgvector later), home-grown auth, GraphQL, ML. **Later, without rework:** links for people outside the family (`share_link`), contacts (built on `person`), document expiry reminders, the activity log screen. All of these can be added as long as the architecture above holds.

| Layer | Choice |
| --- | --- |
| API and workers | NestJS + TypeScript |
| Database access | Kysely (migrations with `kysely-ctl`, types generated with `kysely-codegen`) |
| Database | PostgreSQL |
| Queue | pg-boss |
| Files | S3-compatible storage |
| Processing | sharp, ffmpeg, exiftool, pdf.js (`pdfjs-dist` + `@napi-rs/canvas`); OCR with tesseract.js in A8b |
| Authentication | Better Auth (passkeys, 2FA, organizations) |
| Proxy and deployment | Undecided (any reverse proxy that overwrites `x-forwarded-for`) |
| Client | Angular with a typed client generated from OpenAPI |
| Monorepo | pnpm workspaces |

## 9. API: the contract for web and native

There are two clients: the Angular web app and a separate native app with auto-upload. They share code only through the API, so the API is the project's main contract. The frontend is described in [frontend.md](frontend.md).

1. **Versioning.** All routes live under `/api/v1`. Within a version, only additive changes; anything incompatible goes to `/v2`. Native apps update through app stores with a delay, and old versions must keep working.
2. **OpenAPI as an artifact.** `pnpm openapi` builds `apps/api/openapi.json` from the controllers' `@nestjs/swagger` decorators (every route has an `operationId`; shared schemas are plain JSON-schema objects per module; errors point at the `ApiError` schema). It is committed. CI fails when it or the generated web types (`libs/web/api-client/src/schema.ts`, `openapi-typescript`) are stale, and on pull requests checks it against the base branch with `oasdiff breaking`. The native client is generated from it too.
3. **`GET /me`.** Returns the user (with `locale` and `uiSize`), their families, the active family, and their role and effective permissions in it. Both clients show buttons based on this list; the server still checks against the matrix in `libs/shared/permissions`.
4. **Upload protocol** (section 3) is defined in the API and identical for both clients. Each multipart part uploads independently so the native app can hand it to a system background task (background `URLSession`, WorkManager).
5. **Sync.** `GET /sync?cursor=…` returns changes after the cursor and a new cursor. Synced tables therefore have `updated_at` (or a monotonic change counter), and deletions leave tombstones. This goes into the schema from the start.
6. **Authentication.** Web — cookie, native — bearer token. For passkeys in the native app, the reverse proxy serves `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`.
7. **Previews via stable URLs.** `GET /assets/:id/thumb?size=256|512` (default 256) and `/preview` check permissions and respond with a 302 redirect to a short-lived presigned URL (1 hour), so clients don't depend on URL expiry. The 302 carries `Cache-Control: private, max-age=3000`, shorter than the URL's life; the presigned response is `image/webp` with `private, max-age=31536000, immutable`, since a derivative's bytes never change under its key. An asset the caller cannot see (another family's, another member's private one, deleted) is `404 NOT_FOUND`; the exception is `/thumb` of an asset in the caller's trash (as the Trash screen defines it), which is served, while `/preview` of a deleted asset stays `404`; with no preview yet it is `404 PREVIEW_NOT_READY` while processing and `404 PREVIEW_UNAVAILABLE` otherwise (failed).
8. **Timeline.** `GET /timeline?cursor=&limit=` returns the visible live photos and videos (the caller's own and the family's shared ones), newest first by `sort_at`, as `{ items, nextCursor }`; `limit` defaults to 200, at most 500; the cursor is opaque (base64url of `[sortAt, id]`, compared as a row so equal sort keys never repeat or skip across pages). Each item has `id`, `kind`, `status`, `width`, `height`, `durationMs`, `takenAt` (`{ local, offset }` or null), `sortAt`, `originalName` and `canDelete` (the caller may move it to the trash); local times are text `YYYY-MM-DDTHH:mm:ss.SSS`, never shifted by a zone. A bad cursor or limit is `400 INVALID_REQUEST { field }`. `GET /timeline/summary` returns photo and video counts per month (`YYYY-MM`), so month headings (and the year scrubber, later) are accurate before all pages load. `GET /assets/:id` returns one item in the same shape (`404 NOT_FOUND` when the caller cannot see it); the web uses it to refresh tiles still processing.
9. **Viewer (A4).** `GET /assets/:id/details` returns what the information panel shows: `originalName`, `takenAt`, `fileModifiedAt`, `uploadedAt`, `uploadedBy` (`{ name }`, null when the account is gone), `mime`, `size`, dimensions, `durationMs`, `camera` (`{ make, model, lens }` or null) and, for videos, `video.status` (`processing`, `ready` when `video_720` exists, `failed` when `video_error` is set). `GET /assets/:id/neighbors` returns `{ previous, next }`: the ids just newer and just older in the timeline's order, by the same row comparison, so a viewer opened from a link pages correctly without the timeline loaded. `GET /assets/:id/original` redirects (302, `Cache-Control: private, no-store`) to a presigned GET of the original, served with `Content-Disposition: attachment` and the original name (`filename*` in UTF-8, an ASCII `filename` stand-in). `GET /assets/:id/video` redirects (302, `private, max-age=18000`) to a presigned URL of `video_720.mp4` that lives 6 hours; S3 serves byte ranges on it, so seeking works without a proxy (the roadmap's open question). Its errors: `404 NOT_A_VIDEO`, `VIDEO_NOT_READY` (still processing or transcoding), `VIDEO_UNAVAILABLE` (the rendition or the file failed). All four need `asset:read`; an asset the caller cannot see is `404 NOT_FOUND`. The details carry `canDelete` too.
10. **Trash (A6a).** `POST /assets/delete` and `POST /assets/restore` take `{ ids }` (1–500 UUIDs, else `400 INVALID_REQUEST { field: "ids" }`) and need `asset:delete`; delete answers `{ deleted }`, restore `{ restored, alreadyLive }`. An id the caller cannot see (or, for restore, that is not in their trash) is `404 NOT_FOUND { id }`, one they may not touch `403 FORBIDDEN { id }`, and nothing changes. `GET /trash?cursor=&limit=` (`asset:read`) returns the caller's trash, newest deletion first, as `{ items, nextCursor }`: timeline items plus `deletedAt`, `expiresAt` (30 days later) and `deletedBy` (`{ name }` or null); the cursor holds `deleted_at` to the microsecond. `POST /trash/purge` (`{ ids }`, answers `{ purged }`) and `POST /trash/empty` (answers `{ purged: count }`) need `archive:purge-trash`.
11. **Visibility (A6b).** `POST /assets/visibility` takes `{ ids, visibility }` (1–500 UUIDs; `visibility` is `private` or `family`, else `400 INVALID_REQUEST { field: "visibility" }`) and needs `asset:update`. It answers `{ changed }`, the ids whose visibility differed (an asset already at the asked value is left alone). All or nothing: an id the caller cannot see (another member's private asset, another family's, a deleted or unknown one) is `404 NOT_FOUND { id }`, a visible one they do not own `403 FORBIDDEN { id }`. Each change sets `updated_at` and writes an `asset.visibility` audit event with `{ from, to }`. Timeline items and details carry `visibility` and `canChangeVisibility` (the caller owns it; always false for trash items).
12. **Member lifecycle (A6c).** All in the identity module, each one transaction with its audit event:
    - `POST /family/members/:memberId/role` `{ role }` (`member:update`) answers `{ id, role }`. `role` is exactly one family role, else `400 SINGLE_ROLE_REQUIRED`. Audit: `member.role { from, to }`; an unchanged role writes nothing.
    - `DELETE /family/members/:memberId` (`member:delete`) answers `{ removed: true, filesDeleteAt }`. Audit: `member.remove { role }`.
    - `POST /family/leave` (any role, `asset:read`, no 2FA) answers `{ left: true, filesDeleteAt }`. Audit: `member.leave { role }`.
    - `GET /family/leave-preview` answers `{ privateFiles, lastOwner, filesDeleteAt }`, about the caller's own files only.
    - Rules:
      - a member of another family or an unknown id is `404 NOT_FOUND { id }`;
      - acting on yourself is `403 CANNOT_MANAGE_SELF`;
      - an admin cannot touch an owner nor grant the owner role (`403 FORBIDDEN`);
      - taking away the last owner, by demotion, removal or leaving, is `409 LAST_OWNER`. Every such change first locks the family's owner rows in id order, so two owners demoting each other cannot leave none.
    - Better Auth's `/organization/update-member-role`, `/organization/remove-member` and `/organization/leave` answer `403 FORBIDDEN` for everyone.
13. **Profile and family name.**
    - `PATCH /me/profile` `{ name?, birthday? }` answers `{ name, birthday }`. The name is trimmed, 1–100 characters; `birthday` is `YYYY-MM-DD` (a real date from 1900-01-01 to today, UTC) or `null`. Anything else, or an empty body, is `400 INVALID_REQUEST { field }`. Not archive data, so no audit event. `GET /me` returns `user.birthday`.
    - `user.birthday` is a `date` column, read as text (`YYYY-MM-DD`) like `timestamp`, never shifted by a time zone.
    - `GET /family/members` (any role, `asset:read`) lists the family's members, oldest first: `{ id, userId, name, email, role, createdAt, birthday }`, where `birthday` is `MM-DD` or null. The year is never sent to anyone else.
    - `PATCH /family` `{ name }` (`organization:update`: owners and admins, with the 2FA rule) answers `{ id, name }`; a trimmed name of 1–100 characters, else `400 INVALID_REQUEST { field: "name" }`. Audit: `family.rename { from, to }`; an unchanged name writes nothing. Better Auth's `/organization/update` answers `403 FORBIDDEN` for everyone.
14. **Albums (A7).** In the `albums` module; every change is one transaction with its audit event (`targetType: album`).
    - `GET /albums` answers `{ albums }`, newest first; `GET /albums/:id` one album. Each is shown as the caller sees it: `count` and `ownPrivateCount` (their own private photos in it), `coverAssetId` (the chosen cover if they see it, else the first photo added that they see, else null), `canEdit`, `canDelete`, `canAdd`, `canChangeVisibility`.
    - `POST /albums` `{ title, visibility }` (`album:create`; title trimmed, 1–200 characters) answers 201. Audit: `album.create { visibility }`.
    - `PATCH /albums/:id` `{ title?, visibility?, share?, coverAssetId? }`: rename (`album.rename { from, to }`), switch visibility (the author only; `409 ALBUM_HAS_OTHERS_PHOTOS` when others added photos to a family album; `share: true` with `family` makes the author's private photos in it family too; `album.visibility { from, to }`), pick the cover (a photo of the album the caller sees, else `400 INVALID_REQUEST { field: "coverAssetId" }`; `album.cover { assetId }`).
    - `DELETE /albums/:id` answers 204; the photos stay, the links go, an `album` tombstone is written. Audit: `album.delete`.
    - `GET /albums/:id/assets?cursor=&limit=` pages the album oldest first (`(sort_at, id)` ascending), items as the timeline's plus `canRemove`.
    - `POST /albums/:id/assets` `{ ids, share? }` (`album:create`) adds photos and videos the caller sees, all or none (`404 NOT_FOUND { id }`), and answers `{ added, alreadyThere, shared }`; with `share` on a family album the caller's own private ones become family first. Audit: `album.add { assetIds, shared }`.
    - `POST /albums/:id/assets/remove` `{ ids }` takes them out, all or none (`404 NOT_FOUND { id }` when not in the album, `403 FORBIDDEN { id }` when the caller may not), with an `album_asset` tombstone per link. Audit: `album.remove { assetIds }`.
    - `GET /albums/:id/assets/:assetId/neighbors` answers `{ previous, next, canRemove, isCover }`: the photos just older and just newer in the album's order among those the caller sees, for a viewer opened from a link; a photo not in the album (or trashed, or not seen) is `404 NOT_FOUND`.
    - When a member leaves or is removed, their private albums are hidden (`hidden_with_member_at`); they come back with the member, and the nightly purge erases them (with a tombstone) 30 days after. Their family albums stay with the family.
    - An album the caller cannot see (another family's, someone's private one, a hidden one, a malformed id) is `404 ALBUM_NOT_FOUND`. Rights: [authentication.md](authentication.md).
15. **Documents (A8a).** A document is an asset of kind `document` with a `document_meta` row; the timeline and albums list only photos and videos, the trash lists documents too.
    - `POST /assets/kind` `{ ids, kind }` (`asset:update`; 1–500 ids, `kind` is `document` or `photo`) answers `{ changed }`. Only the owner switches an asset, all or none: an id the caller cannot see is `404 NOT_FOUND { id }`, someone else's `403 FORBIDDEN { id }`, a video or a PDF asked to be a photo `409 KIND_NOT_CONVERTIBLE { id }`. Visibility never changes. Becoming a document creates `document_meta` titled after the file name unless the asset already has one (a document moved to photos keeps its description, tags and people, and gets them back). Each change bumps `updated_at` and writes `asset.kind { from, to }`. Album links stay: a photo that is a document is just not shown in its albums, nor counted, nor used as the cover, until it is a photo again.
    - `GET /assets/:id/original?inline=1` serves a PDF with `Content-Disposition: inline`, for the browser's own viewer; every other file still downloads as an attachment.

**Languages: English and Russian from day one.** Clients translate; the backend returns data and codes (see [i18n.md](i18n.md)).

- `user.locale` (`en` or `ru`) is stored in the profile and returned by `GET /me` together with `uiSize`. On first sign-in it comes from the invitation or `Accept-Language`.
- API errors are codes with parameters (`{"code": "upload.duplicate", "params": {"takenAt": "…"}}`), with no ready-made text. Dates are ISO 8601; the client formats them. A global filter enforces this on our routes: unexpected errors become `INTERNAL` (500) with details only in the log, plain 401 / 403 / 404 become `UNAUTHENTICATED` / `FORBIDDEN` / `NOT_FOUND`, and any other status without a code becomes `HTTP_<status>` (for example `HTTP_400` for malformed JSON). Better Auth's `/api/auth/*` responses keep its `{ code, message }` shape; clients read only `code`.
- Emails (invitation, email verification, password reset) have `en` and `ru` templates; the invitation goes out in `invitation.locale`, everything else in `user.locale`.
- OCR runs with the `rus+eng` languages.
- Full-text search: extracted text and captions get `tsvector` columns for both the `russian` and `english` configurations (generated columns + GIN indexes), and queries search both. Names and exact matches use `pg_trgm`.
- User data (titles, captions, names) is stored as entered and never translated.
