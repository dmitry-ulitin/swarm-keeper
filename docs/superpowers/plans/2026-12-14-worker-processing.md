# Worker Processing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A verified upload becomes a viewable photo. The worker extracts metadata, builds WebP previews (HEIC included, through WebAssembly libheif), and `/assets/:id/thumb|preview` redirect to them.

**Architecture:**
- Verification queues `asset.process-blob` when it inserts a new blob.
- The `ProcessBlob` handler downloads the original to a temp file, then:
  - reads metadata with `exiftool-vendored`;
  - decodes with `sharp`, or with `HeifDecoder` for HEIC, or with the RAW's embedded JPEG;
  - uploads the derivatives;
  - settles the blob and its assets in one `FamilyDb.run`.
- Preview routes check visibility and redirect to presigned GETs.

**Tech Stack:**
- NestJS 12, Kysely, pg-boss 12.41.0.
- `sharp` 0.35.6, `exiftool-vendored` 39.5.0, `libheif-js` 1.23.7 (all pinned exactly; each is older than pnpm's release-age guard).
- Garage, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-14-worker-processing-design.md`

## Global Constraints

- **Archive tables:** `family_id` plus `select enable_family_rls('<table>')` right after `create table`; all access inside `FamilyDb.run`.
- **Formats:**
  - derivatives are WebP: `thumb_256` and `thumb_512` by **height**, width capped at 4× height (centre crop); `preview_1440` by longest side; never upscale;
  - derivative keys are `families/{familyId}/blobs/{blobId}/{kind}.webp`;
  - SVG is refused at upload with `UNSUPPORTED_MEDIA_TYPE`;
  - HEIC/HEIF over 100 MP fails with `UNSUPPORTED_FORMAT`.
- **Capture time:**
  - local time as written; the offset only when the file states it;
  - a QuickTime `CreateDate` without a zone is UTC, stored with offset `0`;
  - no GPS-based zone; the server's zone never enters.
- **Error codes:** `UNSUPPORTED_FORMAT`, `CORRUPT_FILE` (blob processing); `PREVIEW_NOT_READY`, `PREVIEW_UNAVAILABLE`, `NOT_FOUND`, `INVALID_REQUEST` (routes).
- **Presigned GET:** 1 h. The 302 carries `Cache-Control: private, max-age=3000`. The presigned response sets `image/webp` and `private, max-age=31536000, immutable`.
- **Concurrency:** the processing queue has at most 2 jobs per worker; the verification queue keeps 4.
- **Dependencies:** runtime deps of API code also go into `apps/worker/package.json`; shared versions go in the `catalog:`.
- **Generated files:** `pnpm db:types` after the migration; commit `schema.ts`.
- **Commits:** Conventional Commits ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A photo whose EXIF orientation is 6 or 8 must show upright, with portrait dimensions on the blob (test in Task 5 `rotates by EXIF orientation`, and in Task 6 for the blob).
2. A file with no capture date: `takenAtLocal` stays null and `fileModifiedAt` is kept (test in Task 3 and in Task 6 `no-EXIF PNG`).
3. Several assets on one blob, one of them private: the preview route answers 404 to other members for the private one only (test in Task 7).
4. A worker restart in the middle of a job: the retry overwrites derivatives and does not duplicate `blob_derivative` rows (test in Task 6 `runs twice without duplicates`).
5. A huge or corrupt image: the job fails once with `CORRUPT_FILE` or `UNSUPPORTED_FORMAT` and does not throw, so pg-boss does not retry it (test in Task 6).

---

### Task 1: Storage `put` and `presignGet`

**Files:**
- Modify: `apps/api/src/modules/storage/{blob-storage.ts,s3-blob-storage.ts,fs-blob-storage.ts}` and their specs.

**Interfaces:**
- Produces:
  - `BlobStorage.put(key: string, bytes: Uint8Array, contentType: string): Promise<void>`;
  - `BlobStorage.presignGet(key: string, o: { expiresIn: number; contentType?: string; cacheControl?: string }): Promise<string>`. The S3 version maps the options to `ResponseContentType` and `ResponseCacheControl` on the public-endpoint presigner. The Fs version implements `put` and throws "not supported" for `presignGet`.

- [ ] **Step 1: Failing tests** in `s3-blob-storage.spec.ts`:
  - `put` then `head` gives `{ size }`;
  - a `presignGet` fetch returns the bytes with headers `content-type: image/webp` and `cache-control: private, max-age=31536000, immutable`.

  In `fs-blob-storage.spec.ts`: `put` then `read` returns the bytes.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/storage`. Expected: FAIL, the methods do not exist.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): blob storage writes and presigned reads`.

### Task 2: Processing tables

**Files:**
- Create: `apps/api/migrations/<ts>_photo_processing.ts` (`pnpm db:new photo_processing`).
- Modify: `apps/api/src/database/schema.ts` (`pnpm db:types`), `apps/api/src/modules/assets/archive-tables.spec.ts`.

**Interfaces:**
- Produces, in snake_case (Kysely sees camelCase):
  - `blob`: add `processing_status text not null default 'pending' check (in ('pending','ready','failed'))` and `processing_error text`.
  - `blob_derivative`:
    - `id uuid pk default uuidv7()`, `family_id` (FK organization);
    - `blob_id uuid not null references blob(id)`;
    - `kind text not null check (kind in ('thumb_256','thumb_512','preview_1440'))`;
    - `storage_key text not null`, `mime text not null`, `size bigint not null`;
    - `width int not null`, `height int not null`, `created_at timestamptz not null default now()`;
    - unique `(blob_id, kind)`, index `(family_id)`; `enable_family_rls`.
  - `photo_meta`:
    - `blob_id uuid primary key references blob(id)`, `family_id` (FK organization);
    - `camera_make text`, `camera_model text`, `lens text`;
    - `latitude double precision`, `longitude double precision`, `altitude double precision`;
    - `orientation smallint`;
    - `taken_at_local timestamp`, `taken_at_offset int`;
    - `raw jsonb not null default '{}'`, `created_at timestamptz not null default now()`;
    - `enable_family_rls`.
  - `upload.file_modified_at timestamptz` and `asset.file_modified_at timestamptz`, both nullable.
- [ ] **Step 1: Failing tests.** Add `blob_derivative` and `photo_meta` to the `ARCHIVE_TABLES` cases in `archive-tables.spec.ts`: seed one row of each for family A; assert they are invisible to family B and outside `run`. Also: a second derivative with the same `(blob_id, kind)` is a duplicate-key error, and a new blob defaults to `processingStatus = 'pending'`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/archive-tables`. Expected: FAIL (relation does not exist).
- [ ] **Step 3: Migration** (`down` reverses it), then `pnpm db:migrate && pnpm db:types`.
- [ ] **Step 4: Run** the same command, plus `src/database/migrations`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): derivative and photo metadata tables`.

### Task 3: Upload input, queue concurrency, queueing processing

**Files:**
- Modify: `apps/api/src/modules/assets/{upload-input.ts,uploads.service.ts,verify-upload.ts,jobs.ts}` and their specs.
- Modify: `apps/api/src/modules/jobs/jobs.service.ts` and its spec.

**Interfaces:**
- Produces:
  - `UploadInput.fileModifiedAt?: Date`: optional ISO 8601 in the body, rejected with `INVALID_REQUEST { field: 'fileModifiedAt' }` when unparsable or later than 1 day ahead. It is stored on `upload.file_modified_at` and copied to `asset.file_modified_at` by verification.
  - `image/svg+xml` gives `UNSUPPORTED_MEDIA_TYPE`.
  - `JobsService.work<T>(name, handler, options?: { concurrency?: number })`, with a default concurrency of 4.
  - In `jobs.ts`:
    - `PROCESS_BLOB = 'asset.process-blob'`;
    - `interface ProcessBlobJob { familyId: string; blobId: string }`;
    - `PROCESS_RETRY = { retryLimit: 5, retryBackoff: true, expireInSeconds: 30 * 60 }`.
  - Verification, inside its transaction:
    - when it **inserted** the blob, `jobs.send(trx, PROCESS_BLOB, { familyId, blobId }, PROCESS_RETRY)`;
    - when it creates an asset on an existing blob, the asset takes the blob's state:
      - `ready`: `status 'ready'` and `takenAtLocal`/`takenAtOffset` from `photo_meta`;
      - `failed`: `status 'failed'`;
      - `pending`: stays `processing`.
- [ ] **Step 1: Failing tests.**
  - `upload-input.spec.ts`:
    - `image/svg+xml` gives 415;
    - `fileModifiedAt: '2024-05-01T10:00:00Z'` parses to that Date;
    - `'yesterday'` gives `INVALID_REQUEST`/`fileModifiedAt`;
    - a date 2 days in the future gives the same.
  - `verify-upload.spec.ts`:
    - fresh bytes produce exactly one `asset.process-blob` job with `{ familyId, blobId }`;
    - dedup onto an existing blob sends no new job;
    - an asset deduplicated onto a blob set to `ready` with a `photo_meta.takenAtLocal` is `ready` with that time;
    - onto a `failed` blob, the asset is `failed`;
    - `fileModifiedAt` reaches the asset.
  - `jobs.service.spec.ts`: with `concurrency: 1`, two jobs are handled one after the other (the handler records overlap, and none is seen).
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/upload-input src/modules/assets/verify-upload src/modules/jobs`. Expected: FAIL.
- [ ] **Step 3: Implement.** For "inserted", use `returning('id')` on the `on conflict do nothing` insert.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): queue blob processing and accept file modification dates`.

### Task 4: Test fixtures and metadata reading

**Files:**
- Create:
  - `apps/api/test/fixtures/{make-fixtures.sh,README.md}`, plus the committed fixtures: `exif-orient6.jpg`, `no-exif.jpg`, `photo.heic`, `screenshot.png`, `clip.mp4`, `corrupt.jpg`, `raw.dng`;
  - `apps/api/src/modules/assets/media/{metadata.ts,metadata.spec.ts,exiftool.provider.ts}`.
- Modify: `apps/api/package.json` and `apps/worker/package.json` (add `exiftool-vendored`), `pnpm-workspace.yaml` catalog.

**Interfaces:**
- Produces:
  - `EXIFTOOL` Nest provider: one `ExifTool` instance, ended in `onModuleDestroy`.
  - `readMetadata(exiftool: ExifTool, path: string, kind: 'photo' | 'video'): Promise<MediaMeta>` where:

    ```ts
    interface MediaMeta {
      takenAtLocal: string | null;  // 'YYYY-MM-DDTHH:mm:ss[.SSS]', no zone
      takenAtOffset: number | null; // minutes east of UTC
      width: number | null; height: number | null; // displayed, after orientation
      durationMs: number | null;
      orientation: number | null;
      cameraMake: string | null; cameraModel: string | null; lens: string | null;
      latitude: number | null; longitude: number | null; altitude: number | null;
      raw: Record<string, unknown>;  // whitelist: Make, Model, LensModel, ISO, FNumber, ExposureTime, FocalLength, Software
    }
    ```

  - `extractEmbeddedJpeg(exiftool, path, dest): Promise<boolean>`: tries `JpgFromRaw`, then `PreviewImage`; returns false when the file has neither.
- `make-fixtures.sh`:
  - runs `alpine:3.22` (already local) with `apk add exiftool libheif-tools ffmpeg imagemagick`;
  - builds the JPEGs and the PNG, the HEIC (`heif-enc`) and a 1-second MP4 with `creation_time`, and writes the EXIF tags with exiftool;
  - the corrupt JPEG is a truncated copy;
  - `raw.dng` is a CC0 sample from raw.pixls.us. The README records its source and licence, and how to rerun the script.
- [ ] **Step 1: Generate the fixtures** with `sh apps/api/test/fixtures/make-fixtures.sh`. Check each fixture with `exiftool`; every one is under 200 KB except the DNG (under 2 MB).
- [ ] **Step 2: Failing tests** in `metadata.spec.ts`:
  - `exif-orient6.jpg` (written as 640×480, `DateTimeOriginal 2023:07:14 18:05:09`, `OffsetTimeOriginal +03:00`, GPS 55.75/37.62, Make `Apple`) gives `{ takenAtLocal: '2023-07-14T18:05:09', takenAtOffset: 180, width: 480, height: 640, orientation: 6, cameraMake: 'Apple', latitude ≈ 55.75 }`;
  - `no-exif.jpg` gives `takenAtLocal: null, takenAtOffset: null`;
  - `clip.mp4` (`creation_time 2022-01-02T03:04:05Z`) gives `takenAtLocal: '2022-01-02T03:04:05', takenAtOffset: 0, durationMs` in 900–1100;
  - a JPEG with `DateTimeOriginal` and no offset gives `takenAtOffset: null`;
  - `extractEmbeddedJpeg` on `raw.dng` returns true and writes a JPEG that sharp can read; on `no-exif.jpg` it returns false.
- [ ] **Step 3: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/media/metadata`. Expected: FAIL.
- [ ] **Step 4: Implement**, following the design's capture-time order.
- [ ] **Step 5: Run.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(api): media metadata via exiftool, test fixtures`.

### Task 5: Decoding and derivatives

**Files:**
- Create: `apps/api/src/modules/assets/media/{heif-decoder.ts,derivatives.ts,derivatives.spec.ts,heif-decoder.spec.ts}`.
- Modify: package.json files and catalog (add `sharp`, `libheif-js`).

**Interfaces:**
- Produces:
  - `HEIF_DECODER` token, and `interface HeifDecoder { decode(bytes: Uint8Array): Promise<{ width: number; height: number; data: Uint8Array }> }` (RGBA, primary image, transforms applied).
  - `LibheifWasmDecoder implements HeifDecoder`: throws `MediaError('UNSUPPORTED_FORMAT')` above 100 MP, and `MediaError('CORRUPT_FILE')` when libheif fails.
  - `class MediaError extends Error { constructor(readonly code: 'UNSUPPORTED_FORMAT' | 'CORRUPT_FILE') }`.
  - `isHeif(mime: string, head: Uint8Array): boolean`: true for `image/heic` or `image/heif`, or for an `ftyp` brand of `heic`, `heix`, `mif1` or `msf1` at bytes 4–11.
  - `renderDerivatives(input: { path: string } | { raw: { width; height; data } }): Promise<Derivative[]>`, with `interface Derivative { kind: 'thumb_256' | 'thumb_512' | 'preview_1440'; width: number; height: number; bytes: Uint8Array }`:
    - uses sharp with `rotate()` (EXIF orientation), the first page only, and `limitInputPixels` 100 MP;
    - sizes per the Global Constraints;
    - WebP quality 80; no metadata in the output;
    - sharp's "unsupported image format" becomes `MediaError('UNSUPPORTED_FORMAT')`, any other decode error `MediaError('CORRUPT_FILE')`.
- [ ] **Step 1: Failing tests.**
  - `derivatives.spec.ts`:
    - `rotates by EXIF orientation`: `exif-orient6.jpg` (640×480 stored) gives a `thumb_256` of height 256, width 192, and a `preview_1440` of 480×640, not upscaled;
    - a synthetic 4000×500 panorama (made with sharp in the test) gives a `thumb_256` of width 1024 (capped at 4×) and height 256;
    - a 100×100 PNG gives all derivatives at 100×100, never upscaled;
    - every output starts with the WebP `RIFF….WEBP` magic;
    - `corrupt.jpg` rejects with `MediaError` `CORRUPT_FILE`;
    - a text file renamed `.jpg` rejects with `UNSUPPORTED_FORMAT`.
  - `heif-decoder.spec.ts`:
    - `photo.heic` decodes to the dimensions recorded in the fixtures README, and `data.length === w*h*4`;
    - `isHeif` holds for `photo.heic` read with `application/octet-stream`;
    - a decoder fed `no-exif.jpg` bytes rejects with `CORRUPT_FILE`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/media`. Expected: FAIL.
- [ ] **Step 3: Implement.** Check the `libheif-js` API (`wasm-bundle` entry, `HeifDecoder().decode`, `image.display`) against the pinned version.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): previews with sharp and a WebAssembly HEIC decoder`.

### Task 6: The processing job

**Files:**
- Create: `apps/api/src/modules/assets/{process-blob.ts,process-blob.spec.ts}`.
- Modify: `apps/api/src/modules/assets/{upload-jobs.ts,assets.module.ts,cleanup-uploads.ts,cleanup-uploads.spec.ts}`.

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces:
  - `ProcessBlob.run(job: ProcessBlobJob): Promise<void>`, following the design's "Processing a blob" steps 1–8:
    - context `{ familyId, userId: SYSTEM_ACTOR }`;
    - the temp file goes in `os.tmpdir()` and is removed in `finally`;
    - `MediaError` settles the blob `failed` with its code and does not throw; other errors throw, so pg-boss retries;
    - derivative rows are upserted `on conflict (blob_id, kind) do update`;
    - every asset on the blob in `processing` becomes `ready` or `failed`, and a `ready` one gets the capture time;
    - videos: `photo_meta` and the blob's `width`/`height`/`durationMs`, no derivatives.
  - `UploadJobs` (worker only): `work(PROCESS_BLOB, …, { concurrency: 2 })`.
  - `CleanupUploads.run` also re-sends `PROCESS_BLOB` for blobs that are `pending` and created more than 24 h ago. It sends once per run, and pg-boss retries handle the rest.
- [ ] **Step 1: Failing tests** in `process-blob.spec.ts` (real Postgres and Garage; the upload goes through the routes, then `VerifyUpload.run` and `ProcessBlob.run` are called directly):
  - **JPEG** (`exif-orient6.jpg`):
    - blob `ready`, 480×640;
    - three `blob_derivative` rows whose objects exist (`head`);
    - `photo_meta` with `cameraMake: 'Apple'`;
    - the asset is `ready` with `takenAtLocal 2023-07-14 18:05:09` and `takenAtOffset 180`.
  - **`no-EXIF PNG`**: asset `ready` with `takenAtLocal` null; the `fileModifiedAt` given at init is kept.
  - **HEIC**: `ready`, with three derivatives.
  - **DNG**: `ready`, with derivatives from the embedded JPEG.
  - **MP4**: `ready`, `durationMs` set, no derivatives.
  - **Corrupt**: blob and asset `failed` with `processingError: 'CORRUPT_FILE'`, and `run` resolves without throwing.
  - **`runs twice without duplicates`**: set the blob back to `pending` and run again; there are still exactly 3 derivative rows.
  - **Already `ready`**: a no-op.
  - **Through the queue**: a worker-mode app takes an upload to an asset `ready` within 20 s.
  - **Cleanup** (in `cleanup-uploads.spec.ts`): a blob `pending` and 2 days old gets a `PROCESS_BLOB` job; a 1-hour-old one does not.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/process-blob src/modules/assets/cleanup-uploads`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it, then the full API suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): process blobs into metadata and previews`.

### Task 7: Preview routes

**Files:**
- Create: `apps/api/src/modules/assets/{previews.controller.ts,previews.service.ts,previews.spec.ts}`.
- Modify: `assets.module.ts`.

**Interfaces:**
- Produces:
  - `GET /assets/:id/thumb?size=256|512` (default 256) and `GET /assets/:id/preview`, both under `@RequirePermission('asset', 'read')`.
  - `PreviewsService.url(ctx, assetId, kind): Promise<string>`, which throws:
    - `NotFoundException NOT_FOUND` when the asset is not visible (deleted, or another owner's `private`), or the id is not a UUID;
    - `NotFoundException PREVIEW_NOT_READY` while the asset is `processing`;
    - `NotFoundException PREVIEW_UNAVAILABLE` when the asset is `failed`, is a video, or has no such derivative.
  - The controller answers `302` with a `Location` header and `Cache-Control: private, max-age=3000`.
- [ ] **Step 1: Failing tests** in `previews.spec.ts`:
  - a member's processed photo: `thumb?size=512` gives 302 with the cache header, and fetching `Location` gives `image/webp` bytes with the immutable cache header;
  - `preview` gives 302;
  - a viewer gets 302;
  - `size=1024` gives `400 INVALID_REQUEST {field:'size'}`;
  - an asset set to `visibility 'private'` gives 404 `NOT_FOUND` to another member and 302 to its owner;
  - a member of another family gets 404;
  - a `processing` asset gives `PREVIEW_NOT_READY`;
  - a video gives `PREVIEW_UNAVAILABLE`;
  - an unknown id gives `NOT_FOUND`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/previews`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): preview routes redirecting to presigned derivatives`.

### Task 8: Docs and verification

**Files:**
- Modify:
  - `docs/architecture/backend.md`: sections 4, 5 and 9 item 7, per the design's "Docs updated";
  - `CLAUDE.md`: the worker needs perl at runtime for exiftool, `make-fixtures.sh`, and the archive table list;
  - `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`: A2 notes, and an A5 line on the decoder choice.
- [ ] **Step 1: Update the docs.**
- [ ] **Step 2: Run** `pnpm lint && pnpm typecheck && pnpm build && pnpm test && pnpm e2e`. Expected: all green.
- [ ] **Step 3: Manual smoke.** Start the API and the worker (`NODE_ENV=development`); as the dev owner, upload `photo.heic` with curl; `GET /uploads/:id` reaches `done`, and `GET /assets/:assetId/thumb` answers a 302 whose URL serves WebP.
- [ ] **Step 4: Commit** `docs: worker processing in backend.md, CLAUDE.md and the roadmap`.
