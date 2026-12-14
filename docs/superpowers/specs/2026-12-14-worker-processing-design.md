# Worker processing design (archive roadmap step A2)

December 14, 2026. Status: approved by the owner (December 14, 2026).

## Intent

The family should start using the archive as early as possible (`docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`). After A1 a verified upload is an `asset` with bytes in storage, but nothing can show it: no previews, no capture date, no dimensions. A2 makes a verified file a viewable photo. The worker reads its metadata, builds previews, and the stable preview URLs answer with a redirect to them. A3 (web timeline) and A4 (viewer) build on this.

The owner says **HEIC matters**: much of the family shoots on iPhones, so HEIC must work from the first version, everywhere the worker runs.

Today:
- Verification (`apps/api/src/modules/assets/verify-upload.ts`) creates the `asset` with `status = processing` and stops there. Nothing advances it.
- `blob` has `width`, `height`, `duration_ms` columns, all null. `asset` has `taken_at_local` and `taken_at_offset`, also null.
- The machine has no exiftool, ffmpeg or libvips, only perl. The deployment stack is undecided (A5).
- `sharp`'s prebuilt libvips cannot decode iPhone HEIC (HEVC is left out for patent reasons).

## Scope

**Goals:**
- A processing job per blob, queued when verification creates a new blob.
- Metadata with exiftool, for photos and videos:
  - capture time (`taken_at_local` plus the offset when known);
  - dimensions after orientation;
  - video duration;
  - camera make and model, GPS, orientation.
- Previews for photos: `thumb_256` and `thumb_512` for the timeline, `preview_1440` for the viewer, all WebP, built with sharp.
- HEIC/HEIF decoded by a WebAssembly build of libheif, behind an interface that A5 can replace with a native decoder.
- `GET /api/v1/assets/:id/thumb?size=256|512` and `GET /api/v1/assets/:id/preview` answer with a 302 to a short-lived presigned GET.
- The asset status moves from `processing` to `ready` (or `failed`), for every asset on the blob.

**Non-goals:**
- Video posters and transcoding, and therefore ffmpeg (A4). Videos get metadata only, and their preview routes answer `PREVIEW_UNAVAILABLE` until A4 (clients must not treat it as permanent for videos then).
- The web timeline (A3).
- Editing metadata.
- Reprocessing commands.
- Documents and PDFs (A8).
- Faces and ML.
- Choosing the production decoder (A5).

**Anti-goals:**
- A preview or metadata route that shows anything of an asset the caller cannot see.
- A direct or long-lived link to the bucket.
- A job that loops forever on a file it can never decode.
- Losing the original's capture time to the server's time zone.

## Approaches

How HEIC gets decoded:

| | Approach | Trade-off |
| --- | --- | --- |
| **A (chosen by the owner)** | WebAssembly libheif from npm decodes HEIC to raw pixels; the npm `sharp` builds previews from them | Same everywhere (dev, CI, any server), no OS packages. Slower: about 1–2 s per 12 MP photo, hundreds of MB of memory for a 48 MP frame. A big import takes an hour or two instead of minutes |
| B | OS packages (libheif with libde265) and `heif-convert` | Fast, but every machine needs `apt install`. Ubuntu 22.04's libheif dates from 2021 |
| C | Worker in a Docker image with fresh libvips, libheif and exiftool | Fast and it becomes the deployment artifact. But it changes the dev flow (apps run on the host) and pulls the A5 deployment decision into A2 |

## Decided by the owner

- HEIC must work in A2.
- Use the WebAssembly decoder for now, behind an interface; A5 may swap in a native one.

## Design

### Data model

Migration `photo_processing`; both new tables are archive tables (`family_id` and `enable_family_rls`):

- **`blob`** gets `processing_status` (`pending` | `ready` | `failed`, default `pending`) and `processing_error`. Existing rows stay `pending` and get processed when a job for them is sent.
- **`blob_derivative`**:
  - `id`, `family_id`, `blob_id` (FK);
  - `kind` (`thumb_256` | `thumb_512` | `preview_1440`; A4 adds video kinds);
  - `storage_key`, `mime` (`image/webp`), `size`, `width`, `height`, `created_at`;
  - unique `(blob_id, kind)`, index on `family_id`.
- **`photo_meta`**, one row per processed blob, photo or video (the name follows `backend.md`; Claude's call to use it for videos too rather than add a second table), describing the bytes (an owner's later edits go on the asset, not here):
  - `blob_id` (PK, FK), `family_id`;
  - `camera_make`, `camera_model`, `lens`;
  - `latitude`, `longitude`, `altitude`;
  - `orientation` (EXIF 1–8);
  - `taken_at_local`, `taken_at_offset` (minutes, null when unknown);
  - `raw` (jsonb, a whitelisted subset of tags; builder's call which), `created_at`.
- **`blob`** `width`, `height` (as displayed, after orientation) and `duration_ms` (videos) are filled by processing.
- **`asset`** `taken_at_local` and `taken_at_offset` are copied from `photo_meta` when processing finishes, onto every asset on the blob, and onto any asset created later on an already-processed blob. Assets are the per-owner record, and edits in a later step change only the asset.

### Queueing

- Verification sends `asset.process-blob { familyId, blobId }` in its own transaction, only when it **inserted** a new blob.
- An asset created on an existing blob takes the blob's state:
  - blob `ready`: the asset is `ready` at once, with the blob's capture time;
  - blob `pending`: the asset stays `processing`;
  - blob `failed`: the asset is `failed`.
- The job runs in `FamilyDb.run({ familyId, userId: SYSTEM_ACTOR })`. It works per blob, so no person is acting.
- Retries: like verification (backoff, several attempts, an expiry sized for a large decode).
- A **permanent** decode failure (unsupported or corrupt format) does not throw. It marks the blob `failed` with a code (`UNSUPPORTED_FORMAT`, `CORRUPT_FILE`) and finishes. Only transient errors (storage, database) throw and get retried.
- The nightly cleanup also re-sends jobs for blobs still `pending` more than a day after creation. This covers a lost job and the rows that existed before A2.

### Processing a blob

1. Read the blob row. Return if it is not `pending` (idempotent).
2. Download the original to a temporary file. exiftool reads files, and sharp and libheif need the bytes anyway. The file is deleted afterwards whatever happens.
3. **Metadata** via `exiftool-vendored` (bundles exiftool, runs on the system perl; one process pool per worker, ended on shutdown).
   - **Capture time**, in order: `SubSecDateTimeOriginal`/`DateTimeOriginal` with `OffsetTimeOriginal`; then `CreateDate`; for videos the QuickTime `CreationDate` (which carries a zone) or `CreateDate` (UTC by the QuickTime spec).
   - The local time is stored as written. The offset is set only when the file states it; a time with no offset keeps `taken_at_offset` null. The server's time zone never enters.
   - A QuickTime `CreateDate` without a zone is UTC by the QuickTime spec: it is stored as that UTC time with offset `0`. A known offset means the instant is known, and clients may show it in the viewer's zone. Inferring a zone from GPS is not done (it needs a time-zone database; a later step may add it). Claude's call.
   - No capture time at all (screenshots, PNGs, files whose EXIF was stripped): `taken_at_local` stays null. As a fallback the upload init gains an optional `fileModifiedAt` (ISO 8601, the browser's `File.lastModified` or the phone's file date). The change to the A1 contract is additive. It is stored on `upload` and copied to a new nullable `asset.file_modified_at`. The timeline (A3) sorts by `coalesce(taken_at_local, file_modified_at, created_at)`. A2 adds the column and validation; A3 adds the index it needs. Claude's call.
   - **Dimensions and duration**: `ImageWidth`/`ImageHeight`, swapped for orientations 5–8; video `Duration`.
4. **Formats** (Claude's call):
   - **sharp directly**: JPEG, PNG, WebP, AVIF, TIFF and GIF. Only the first frame of a GIF is used.
   - **HEIC/HEIF**: through the `HeifDecoder`.
   - **Camera RAW** (DNG, CR2, CR3, NEF, ARW, RAF, ORF, RW2): previews come from the largest embedded JPEG, which exiftool extracts (`JpgFromRaw`, else `PreviewImage`). It is a cheap and good-enough preview, and the RAW original stays untouched. A RAW with no embedded JPEG fails with `UNSUPPORTED_FORMAT`.
   - **SVG** is refused at upload (`UNSUPPORTED_MEDIA_TYPE`): rasterising user SVG is attack surface, and an SVG is not a photo.
   - **Anything else** sharp cannot read (BMP, PSD…) fails with `UNSUPPORTED_FORMAT`.
   - A failed blob stays failed, and a re-upload of the same bytes dedups onto it. A reprocess command (a later step) will retry failed blobs once the decoders improve.
5. **Photos** (`kind = photo`):
   - decode, HEIC/HEIF (by MIME or by the file's `ftyp` brand) through the `HeifDecoder`, everything else straight with sharp;
   - apply orientation (sharp's `rotate()` for EXIF; libheif already applies HEIF transforms);
   - resize and encode three WebP derivatives;
   - upload them to `families/{familyId}/blobs/{blobId}/{kind}.webp` (new `BlobStorage.put`).

   Sizes (Claude's call):
   - `thumb_256` and `thumb_512` are **height** 256 and 512, because the justified timeline lays out rows by height. Width follows the aspect ratio, capped at 4× the height so a panorama does not make a huge thumbnail (the cap crops the centre).
   - `preview_1440` fits the longest side into 1440.
   - Never upscale. WebP quality around 80, builder's call. Metadata is stripped from derivatives.
6. **Videos**: metadata only; no derivatives until A4.
7. In one transaction:
   - upsert `photo_meta` and the `blob_derivative` rows;
   - set blob `width`/`height`/`duration_ms` and `processing_status = ready`;
   - for every asset on the blob that is `processing`, set `status = ready`, its capture time and `updated_at`.

   On a permanent failure, the blob and its `processing` assets become `failed`.
8. Derivative objects are written before the transaction and overwritten on a retry. Their keys are deterministic, so nothing leaks.

### HEIC decoder

- `HeifDecoder` interface: `decode(bytes: Uint8Array): Promise<{ width; height; data: Uint8Array /* RGBA */ }>`, primary image only, transforms applied.
- Implementation: `libheif-js` (WebAssembly; the pinned version must pass pnpm's release-age guard).
- Pixel limit: refuse images over 100 MP with `UNSUPPORTED_FORMAT` (a 48 MP iPhone frame is about 190 MB of RGBA; bigger ones would exhaust memory).
- Concurrency: the processing queue runs at most 2 jobs at once per worker process (the verification queue keeps 4), to bound memory. Builder's call within that.
- A5 can replace the implementation with a native one without touching the pipeline.

### Preview routes

- `GET /api/v1/assets/:id/thumb?size=256|512` (default 256) and `GET /api/v1/assets/:id/preview`.
- Both require `@RequirePermission('asset', 'read')` and run in `FamilyDb.run`.
- The asset must be visible to the caller: not deleted, and either their own or `visibility = family`. Anyone else gets `404 NOT_FOUND`, the same as an unknown id.
- Derivative present: `302` to a presigned GET (new `BlobStorage.presignGet`, 1 hour).
  - The 302 response carries `Cache-Control: private, max-age=3000`, shorter than the URL's life, so a cached redirect never points at an expired URL.
  - The presigned URL sets `ResponseContentType: image/webp` and `ResponseCacheControl: private, max-age=31536000, immutable`, since derivative bytes never change for a key.
- No derivative: `404` with `PREVIEW_NOT_READY` while the asset is `processing`, `PREVIEW_UNAVAILABLE` when it is `failed` or a video (until A4). The client shows a placeholder tile.
- `size` other than 256 or 512: `400 INVALID_REQUEST { field: 'size' }`.

### Storage

`BlobStorage` gains:
- `put(key, bytes, contentType)`;
- `presignGet(key, { expiresIn, contentType?, cacheControl? })`.

`FsBlobStorage` implements `put`. Usage figures (`backend.md`, storage usage) now include derivatives.

### Tests

- **Fixtures** (committed, small, under `apps/api/test/fixtures/`):
  - a JPEG with EXIF date, offset, GPS and orientation 6;
  - a JPEG without EXIF;
  - a DNG (or other RAW) with an embedded JPEG;
  - an iPhone-style HEIC;
  - a PNG;
  - a short MP4 with a creation date;
  - a corrupt JPEG.

  The builder chooses how to produce the HEIC fixture (for example `heif-enc` in a throwaway container) and records it in a README next to the fixtures.
- **Integration** (Postgres and Garage):
  - processing each fixture gives the expected `photo_meta`, blob dimensions (portrait for orientation 6), three derivatives with the expected heights, and assets `ready` with the capture time;
  - a HEIC decodes;
  - the video gets duration and date and no derivatives;
  - the corrupt file fails without retrying;
  - a job for a `ready` blob is a no-op;
  - an asset deduplicated onto a ready blob is `ready` at once.
- **Routes**:
  - 302 with the cache headers;
  - 404 for another member's private asset (set directly) and for another family;
  - `PREVIEW_NOT_READY` and `PREVIEW_UNAVAILABLE`;
  - bad `size`;
  - a viewer can read previews.
- **Through the queue**: a worker-mode app takes an upload to an asset `ready` with a working thumb redirect.

## Docs updated in the same change

- `backend.md`:
  - section 4 (the processing job, the HEIC decoder, exiftool on perl);
  - section 5 (`blob.processing_status`, `blob_derivative`, `photo_meta` per blob);
  - section 9 item 7 (the cache headers and the 404 codes).
- `CLAUDE.md`: the worker needs perl at runtime, for exiftool.
- Archive roadmap: A2 row done when merged; A5 notes the decoder choice.

## Left to the builder

- Which tags go into `photo_meta.raw`.
- WebP quality.
- Retry counts and expiry for the processing job.
- The exact concurrency (at most 2).
- How the temp file is named and where it lives (`os.tmpdir()`).
- How the HEIC fixture is produced.
- Package versions (pinned exactly, past the release-age guard).
