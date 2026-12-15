# Viewer and Video Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A family member opens a tile full screen, pages through photos, reads an information panel, downloads the original, and plays videos in the browser.

**Architecture:**
- **Worker:** gives videos a poster (thumbs and preview made from one frame) inside `asset.process-blob`. A new `asset.transcode-video` job, one at a time per worker, writes a 720p H.264 MP4 through ffmpeg from `ffmpeg-static`.
- **API:** four read routes under `/api/v1/assets/:id`: details, neighbors, original, video. The last two are 302s to presigned URLs.
- **Web:** a viewer child route `/photos/:id` in the gallery feature, over the timeline.

**Tech Stack:**
- API and worker: NestJS 12, Kysely, pg-boss, sharp, `ffmpeg-static` 5.3.0, `@aws-sdk/lib-storage`.
- Web: Angular 22 (zoneless, signals), `@ngrx/signals`.
- Tests: Vitest, Playwright 1.65.1.

**Spec:** `docs/superpowers/specs/2026-12-15-viewer-video-design.md`

## Global Constraints

- **CLAUDE.md invariants:**
  - family data only inside `FamilyDb.run`;
  - errors as `{ code, params }`;
  - `/api/v1` changes additive, every route with `@ApiOperation({ operationId })` and `@ApiErrors`, then `pnpm openapi && pnpm api-client:build`;
  - no literal text in templates, en and ru keys, ICU plurals, `Intl` for dates, numbers and sizes;
  - tokens only, no fixed widths;
  - standalone, zoneless, OnPush, signals;
  - feature layers `data-access`/`feature`/`ui`, and features never import each other (Sheriff).
- **Visibility** is `visibleAssets(trx, ctx)` (`apps/api/src/modules/assets/visibility.ts`). An asset the caller cannot see is `404 NOT_FOUND`. All new routes need `asset:read`.
- **Presigned URLs never appear in HTML or JSON.** Clients use `/api/v1/assets/:id/{thumb,preview,original,video}`.
- **URL lifetimes:**
  - original: 1 h, with `Cache-Control: private, no-store` on the 302;
  - video: 6 h (`21600` s), with `Cache-Control: private, max-age=18000` on the 302.
- **Storage keys:** `families/{familyId}/blobs/{blobId}/video_720.mp4` (derivative kind `video_720`, mime `video/mp4`). Poster derivatives reuse the `thumb_256`, `thumb_512` and `preview_1440` keys.
- **Transcode settings:**
  - `libx264 -preset veryfast -crf 23 -pix_fmt yuv420p`;
  - AAC 128 kb/s only when the source has audio;
  - `-movflags +faststart`;
  - shorter side ≤ 720 px, never upscaled, even dimensions, rotation applied.
- **Jobs:**
  - `asset.transcode-video` runs at concurrency 1 per worker, with `retryLimit` 3, backoff, and `expireInSeconds` 21600;
  - `asset.process-blob` keeps concurrency 2.
- **Dependencies:**
  - pinned exactly; shared ones in the `catalog:` of `pnpm-workspace.yaml`;
  - each runtime dependency of API code also in `apps/worker/package.json`;
  - `ffmpeg-static` gets `allowBuilds: true`;
  - the binary path is `process.env.FFMPEG_PATH || (ffmpeg-static default export)`.
- **Viewer paging** replaces the URL (`replaceUrl: true`). "Previous" is newer and "next" is older, in timeline order `sort_at desc, id desc`.

## Review Focus

1. **A file name with Cyrillic, quotes or `;`** must download under that exact name. Pinned in Task 6 (`original disposition keeps a Cyrillic name with quotes`).
2. **A video without an audio track** must transcode, not fail. Pinned in Task 3 (`transcodes a clip without audio`).
3. **A 1-second clip** must get a poster. Seeking to 1 s would land past the last frame, so the seek is `min(1 s, duration / 2)`. Pinned in Task 3 (`takes a poster from a 1 s clip`).
4. **Holding → down**, so answers for earlier ids arrive after later ones, must never show a stale photo or panel. Pinned in Task 8 (`ignores details that arrive for an id no longer shown`).
5. **A cold link to an asset the member cannot see**, or one that was deleted, shows a "not available" state with a way back, never a blank dark screen. Pinned in Task 8 (`shows not available for a 404`).

---

### Task 1: Viewer mockup

**Files:**
- Create: `docs/design/mockups/gallery/viewer.html`

**Interfaces:**
- Produces: the layout Tasks 8 and 9 follow:
  - top bar (close, date, Information, Download);
  - side panel on wide screens, bottom sheet under 600 px;
  - arrows at the edges.

- [ ] **Step 1:** Write the mockup in the fragment style of `docs/design/mockups/gallery/timeline.html` (inline CSS vars from `tokens.json`, English copy). Include:
  - a desktop frame: photo, panel open with rows "Taken", "Camera", "Size", "File", "Uploaded by";
  - a 360 px phone frame: bottom sheet open;
  - a video frame in the "processing" state.
- [ ] **Step 2:** Render the mockup at 360 px with Playwright. Expected: `document.documentElement.scrollWidth === 360`.
- [ ] **Step 3: Commit** `docs(design): viewer mockup`

### Task 2: Streaming put in BlobStorage

**Files:**
- Modify: `apps/api/src/modules/storage/blob-storage.ts`, `s3-blob-storage.ts`, `fs-blob-storage.ts`
- Test: `apps/api/src/modules/storage/s3-blob-storage.spec.ts`, `fs-blob-storage.spec.ts`
- Modify: `pnpm-workspace.yaml` (catalog: `@aws-sdk/lib-storage` at the same version as `@aws-sdk/client-s3`, 3.1189.0, or the newest the release-age guard accepts), `apps/api/package.json`, `apps/worker/package.json`

**Interfaces:**
- Produces: `BlobStorage.putStream(key: string, body: Readable, contentType: string): Promise<{ size: number }>`. It uploads any size, multipart when large, and returns the bytes written.

- [ ] **Step 1: Write failing tests** in both specs:
  - `putStream writes a stream and reports its size` (3 MiB of random bytes, then `head` returns the same size, and `read` returns the same bytes);
  - for S3, `putStream uploads a body larger than one part` (12 MiB, against Garage).
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/storage`. Expected: FAIL, `putStream` is not a function.
- [ ] **Step 3: Implement.**
  - S3: `Upload` from `@aws-sdk/lib-storage` with `partSize` 8 MiB and `queueSize` 2; count the bytes with a pass-through.
  - FS: `pipeline` into the file.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): stream uploads into blob storage`

### Task 3: ffmpeg media helpers

**Files:**
- Create: `apps/api/src/modules/assets/media/video.ts`
- Test: `apps/api/src/modules/assets/media/video.spec.ts`
- Modify: `pnpm-workspace.yaml` (catalog `ffmpeg-static: 5.3.0`; `allowBuilds: ffmpeg-static: true`), `apps/api/package.json`, `apps/worker/package.json`

**Interfaces:**
- Consumes: `MediaError` from `media/derivatives.ts` (code `CORRUPT_FILE`).
- Produces:
  - `ffmpegPath(): string`;
  - `renditionSize(width: number, height: number): { width: number; height: number }`: shorter side `min(720, shorter)`, aspect kept, both even;
  - `extractPoster(input: string, output: string, durationMs: number | null): Promise<void>`: one PNG frame at `min(1000, durationMs / 2)` ms (0 when the duration is null), upright;
  - `transcode720(input: string, output: string, size: { width: number; height: number }): Promise<void>`;
  - both throw `MediaError('CORRUPT_FILE')` when ffmpeg says it cannot decode, and a plain `Error` otherwise (spawn failure, non-zero exit for other reasons, timeout).

- [ ] **Step 1: Write failing tests.** Read outputs back with `exiftool-vendored`; take the fixtures from `fixture()` in `../testing.ts`.
  - `renditionSize keeps small videos and scales the shorter side to 720`:
    - (160,120) → (160,120);
    - (3840,2160) → (1280,720);
    - (1080,1920) → (720,1280);
    - (1001,721) → even values with shorter side 720.
  - `takes a poster from a 1 s clip`: `clip.mp4` with `durationMs` 1000 gives a PNG of 160×120.
  - `takes an upright poster from a portrait clip`: `clip-portrait.mp4` gives a PNG with height > width.
  - `transcodes to H.264 with faststart`:
    - the output's `CompressorID`/`VideoCodec` is H.264 (`avc1`);
    - the `moov` atom comes before `mdat` (read the first 64 KiB and compare the offsets of `moov` and `mdat`).
  - `transcodes a clip without audio`: build one in the test with ffmpeg (`-an` copy of `clip.mp4`); the transcode succeeds.
  - `rejects an unreadable video as CORRUPT_FILE`: the first 2 KiB of `clip.mp4` written to a temp file.
- [ ] **Step 2: Run** `pnpm install`, then `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/media/video.spec.ts`. Expected: FAIL, the module does not exist.
- [ ] **Step 3: Implement** with `child_process.spawn` (no shell). Collect stderr. A timeout of 6 h for transcode and 60 s for posters kills the process.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): ffmpeg posters and 720p renditions`

### Task 4: Video posters in process-blob, and the transcode job

**Files:**
- Create: `apps/api/migrations/<ts>_video_rendition.ts`: `blob.video_error text null`. No RLS change: `blob` already has its policy.
- Run `pnpm db:types` and commit `apps/api/src/database/schema.ts`.
- Modify: `apps/api/src/modules/assets/jobs.ts`, `process-blob.ts`, `upload-jobs.ts`, `cleanup-uploads.ts`, `media/derivatives.ts` (`DerivativeKind` adds `'video_720'`), `assets.module.ts`
- Create: `apps/api/src/modules/assets/transcode-video.ts`
- Test: `process-blob.spec.ts`, `apps/api/src/modules/assets/transcode-video.spec.ts`, `cleanup-uploads.spec.ts`

**Interfaces:**
- Consumes: Task 2's `putStream`, and Task 3's `extractPoster`, `transcode720`, `renditionSize`.
- Produces:
  - `TRANSCODE_VIDEO = 'asset.transcode-video'`;
  - `TRANSCODE_RETRY = { retryLimit: 3, retryBackoff: true, expireInSeconds: 21600 }`;
  - `TranscodeVideoJob { familyId: string; blobId: string }`;
  - `TranscodeVideo.run(job, attempt?)`;
  - a shared `makePoster(...)` used by both jobs (the builder picks where it lives);
  - `blob.videoError: string | null`;
  - a `video_720` derivative row.

- [ ] **Step 1: Write failing tests.**
  - In `process-blob.spec.ts`, replace `gives a video its duration and date but no previews` with `gives a video its duration, date and poster previews, and queues its transcode`:
    - `thumb_256`, `thumb_512` and `preview_1440` rows exist;
    - the asset is `ready`;
    - one `asset.transcode-video` job exists in `pgboss.job` with `data->>'blobId'` = the blob.
  - Also add `fails an unreadable video at once with CORRUPT_FILE`.
  - In `transcode-video.spec.ts`:
    - `writes video_720 with its size and dimensions`: the row has `kind` `video_720`, `mime` `video/mp4`, and width × height from `renditionSize`; the object exists;
    - `adds a poster to a ready video that has none`: an A2-style blob, ready with no thumbs, gets thumbs; status and `photo_meta` are unchanged;
    - `records CORRUPT_FILE as the rendition's error and leaves the asset ready`;
    - `gives up after the last attempt with PROCESSING_FAILED in video_error`;
    - `runs twice without duplicates`;
    - `does nothing for a photo or a deleted blob`.
  - In `cleanup-uploads.spec.ts`, `queues a transcode for ready videos without a rendition, error or pending job`:
    - three blobs: one without a rendition (queued);
    - one with `video_error` (skipped);
    - one with a waiting job (skipped).
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/process-blob.spec.ts src/modules/assets/transcode-video.spec.ts src/modules/assets/cleanup-uploads.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **process-blob:** videos run `makePoster` and then `renderDerivatives({ path: posterPng })`. In `settle`, a video's blob keeps the dimensions from metadata, not from the poster. `jobs.send(trx, TRANSCODE_VIDEO, …, TRANSCODE_RETRY)` goes in the same transaction that settles a video.
  - **TranscodeVideo:**
    - load the blob (skip unless it is a ready video);
    - stream the original to a temp dir;
    - if `thumb_256` is missing, make the poster derivatives and upsert their rows;
    - `transcode720`, then `putStream`, then upsert the `video_720` row and clear `video_error`;
    - on `MediaError`, set `video_error` to its code without throwing;
    - on the last attempt, set `video_error` to `PROCESSING_FAILED`;
    - remove the temp dir in `finally`.
  - **Registration:** in `upload-jobs.ts`, with `{ concurrency: 1 }`.
  - **Cleanup:** add the query from the test, using the existing "no waiting job" `not exists` pattern.
- [ ] **Step 4: Run** the same command, then the whole assets folder. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): video posters and a 720p transcode job`

### Task 5: Details and neighbors routes

**Files:**
- Create: `apps/api/src/modules/assets/details.service.ts`
- Modify: `assets.controller.ts`, `openapi.ts` (schemas `AssetDetails`, `AssetNeighbors`), `assets.module.ts`, `timeline.service.ts` (export the sort-key comparison for reuse if needed)
- Test: `apps/api/src/modules/assets/details.spec.ts`

**Interfaces:**
- Produces:
  - `GET /api/v1/assets/:id/details`, `operationId` `getAssetDetails`, returns `AssetDetails` exactly as in the spec's API design;
  - `GET /api/v1/assets/:id/neighbors`, `operationId` `getAssetNeighbors`, returns `{ previous: string | null; next: string | null }`;
  - `video.status` is `'ready'` with a `video_720` row, `'failed'` with `video_error`, else `'processing'`; it is `null` for photos.

- [ ] **Step 1: Write failing tests:**
  - `details of a photo carry camera, size, file and uploader`: fixture `exif-orient6.jpg` gives camera `{ make: 'Apple', model: 'iPhone 15', lens: … }`, and `uploadedBy.name` is the uploader's name;
  - `details omit camera when none is known` (`no-exif.jpg` gives `camera: null`);
  - `details give uploadedBy null when the uploader's account is gone` (set `owner_id` null as the owner);
  - `details of a video report its rendition status`: processing, then ready after inserting the row, then failed after setting `video_error`;
  - `neighbors follow timeline order and are null at the ends`;
  - `neighbors never repeat or skip across equal sort keys`;
  - `neighbors skip another member's private and deleted assets`;
  - `another member's private asset, another family's and a deleted one are NOT_FOUND on both routes`;
  - `a viewer may read both`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/details.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Details: one query over `visibleAssets` joining `blob`, `photo_meta`, `user` (on `asset.owner_id`) and the `video_720` derivative.
  - Neighbors: two `limit 1` keyset queries over `visibleAssets`, restricted to photos and videos, with the timeline's row comparison:
    - previous: `(sort_at, id) > (…)`, ordered ascending;
    - next: `(sort_at, id) < (…)`, ordered descending.
  - Register the routes before `:id` if route order matters.
- [ ] **Step 4: Run** the same command, then `pnpm openapi && pnpm api-client:build`, then `apps/api/src/openapi/openapi.spec.ts`. Expected: PASS, and both generated files change.
- [ ] **Step 5: Commit** `feat(api): asset details and neighbors`

### Task 6: Original download and video routes

**Files:**
- Modify: `apps/api/src/modules/assets/previews.service.ts` (or a sibling `media-urls.service.ts`), `previews.controller.ts`, `openapi.ts`
- Modify: `apps/api/src/modules/storage/blob-storage.ts`, `s3-blob-storage.ts`, `fs-blob-storage.ts`: `presignGet` options gain `contentDisposition?: string`
- Test: `apps/api/src/modules/assets/previews.spec.ts` (or a new `media-urls.spec.ts`)

**Interfaces:**
- Produces:
  - `GET /api/v1/assets/:id/original`, `operationId` `getAssetOriginal`, a 302;
  - `GET /api/v1/assets/:id/video`, `operationId` `getAssetVideo`, a 302;
  - `contentDisposition(name: string): string` returns `attachment; filename="<ascii, quotes and backslashes replaced by _>"; filename*=UTF-8''<encodeURIComponent, plus ' ( ) * escaped>`.

- [ ] **Step 1: Write failing tests:**
  - `original redirects to the bytes with the original's name`: follow the 302; the body equals the uploaded bytes; the `Content-Disposition` header holds `filename*=UTF-8''`;
  - `original disposition keeps a Cyrillic name with quotes`: `contentDisposition('Отпуск "2023"; №1.jpg')` round-trips through `decodeURIComponent` to the same name, and its ASCII part has no `"` inside;
  - `the original's redirect is not cached` (`private, no-store`);
  - `video redirects to the rendition, which serves byte ranges`: insert a `video_720` object and row, then `GET` the presigned URL with `Range: bytes=0-99` against Garage; expect 206 and 100 bytes;
  - `video errors: NOT_A_VIDEO, VIDEO_NOT_READY, VIDEO_UNAVAILABLE`;
  - `both are NOT_FOUND for assets the caller cannot see`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/previews.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Pass `ResponseContentDisposition` to `GetObjectCommand`. Use the lifetimes and cache headers from Global Constraints.
- [ ] **Step 4: Run** the same command, then `pnpm openapi && pnpm api-client:build`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): original download and video playback redirects`

### Task 7: Viewer data access

**Files:**
- Create: `libs/web/features/gallery/src/data-access/viewer-api.ts`, `viewer.store.ts`
- Modify: `libs/web/features/gallery/src/data-access/index.ts` (re-export `AssetDetails`, `AssetNeighbors` types from `@swarm-keeper/api-client`; add the aliases there too)
- Test: `libs/web/features/gallery/src/data-access/viewer.store.spec.ts`

**Interfaces:**
- Consumes: Task 5's routes.
- Produces:
  - `ViewerApi.details(id): Promise<AssetDetails>`;
  - `ViewerApi.neighbors(id): Promise<AssetNeighbors>`;
  - `ViewerStore`, provided on the viewer route, with:
    - state `{ id, details, neighbors, status: 'loading' | 'ready' | 'missing' | 'error', panelOpen }`;
    - methods `show(id)`, `togglePanel()`;
    - computed `previousId`, `nextId`;
    - an internal poll of details every 5 s while `details.video.status === 'processing'`;
    - prefetching of the neighbours' details and previews (`new Image().src = '/api/v1/assets/<id>/preview'`).
  - `panelOpen` persists in `sessionStorage` under `sk.viewer.panel`.

- [ ] **Step 1: Write failing tests** with a fake `ViewerApi` and fake timers:
  - `show loads details and neighbors together`;
  - `ignores details that arrive for an id no longer shown` (resolve id A after id B; the state shows B);
  - `a 404 makes the status missing`;
  - `polls a processing video every 5 s and stops when ready or when the id changes`;
  - `prefetches the neighbours' previews`;
  - `remembers the panel for the session`.
- [ ] **Step 2: Run** `cd apps/web && npx ng test --watch=false --include='../../../libs/web/features/gallery/src/data-access/viewer.store.spec.ts'`. Expected: FAIL.
- [ ] **Step 3: Implement** `ViewerStore` with `signalStore`, a per-`show` generation counter, as in `TimelineStore`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): viewer store`

### Task 8: Viewer page and timeline links

**Files:**
- Create in `libs/web/features/gallery/src/`:
  - `feature/viewer.page.ts`, `.html`, `.scss`;
  - `ui/info-panel.ts`, `.html`, `.scss`;
  - `ui/media-view.ts` (photo, or video in its three states).
- Modify: `feature/gallery.routes.ts` (child `photos/:id` of the timeline route, `providers: [ViewerStore]`), `feature/timeline.page.html` (a `<router-outlet />`; tiles wrapped in `<a [routerLink]="['/photos', id]">`), `ui/index.ts`
- Modify: `apps/web/src/i18n/gallery/en.json`, `ru.json` (`viewer.*` keys); `libs/web/ui/icons.json` (`chevron_left`, `chevron_right`, `info`) and `pnpm icons:build`; `docs/design/tokens.json` only if a viewer token is missing (then `pnpm tokens:build`)
- Test: `feature/viewer.page.spec.ts`, `feature/info-panel.spec.ts` (UI specs live in `feature/`, as in A3, because of the Sheriff layer rules)

**Interfaces:**
- Consumes: `ViewerStore` from Task 7; `TimelinePage`; Task 6's URLs.
- Produces: hooks for e2e:
  - `viewer`;
  - `viewer-close`;
  - `viewer-previous`, `viewer-next`;
  - `viewer-info`;
  - `viewer-download` (an `<a href="/api/v1/assets/:id/original">`);
  - `viewer-photo`, `viewer-video`, `viewer-video-processing`, `viewer-video-failed`, `viewer-missing`;
  - `info-panel` with rows `info-taken`, `info-camera`, `info-size`, `info-file`, `info-uploader`;
  - `photo-link` on tiles.

- [ ] **Step 1: Write failing tests.**
  - `viewer.page.spec.ts`:
    - `→ and ← page with replaceUrl, Esc closes, I toggles the panel`;
    - `arrows hide at the ends`;
    - `a swipe of more than a quarter of the width pages`;
    - `shows not available for a 404`;
    - `the three video states: processing, playable with src /api/v1/assets/<id>/video, failed with a download hint`;
    - `closing returns focus to the tile`;
    - `no literal text in templates`.
  - `info-panel.spec.ts`:
    - `rows for known values only, in en and ru` (date via `Intl` with the offset when known; size `5.9 kB` / `5,9 кБ` through the existing byte formatter; "Former member" / "Бывший участник" when `uploadedBy` is null);
    - `no literal text`.
  - `timeline.page.spec.ts`: `tiles link to /photos/<id>`.
- [ ] **Step 2: Run** `cd apps/web && npx ng test --watch=false --include='../../../libs/web/features/gallery/src/**/*.spec.ts'`. Expected: FAIL.
- [ ] **Step 3: Implement** the page as a fixed overlay with `role="dialog"`, `aria-modal="true"`, labelled by the date.
  - Keys come from a `(document:keydown)` host listener.
  - Swipes come from pointer events, skipped when the target is inside `<video>`.
  - Close: `history.back()` if the viewer was entered from the timeline (a navigation-state flag), else `router.navigateByUrl('/')`.
  - Paging: `router.navigate(['/photos', id], { replaceUrl: true })`.
  - The panel sits beside the media at ≥ 600 px and is a bottom sheet below, using container or media queries and tokens.
- [ ] **Step 4: Run** the same command, then `pnpm lint`. Expected: PASS, i18n check clean.
- [ ] **Step 5: Commit** `feat(web): photo and video viewer with an information panel`

### Task 9: End to end

**Files:**
- Create: `apps/web-e2e/tests/viewer.spec.ts`
- Modify: `apps/web-e2e/support/fixtures.ts` if a helper is shared with `upload-timeline.spec.ts` (e.g. `uploadFiles(page, files)`)

**Interfaces:**
- Consumes: Task 8's hooks; fixtures `exif-orient6.jpg`, `no-offset.jpg`, `clip.mp4`.

- [ ] **Step 1: Write the scenarios** (a fresh member in the project's locale, as in `upload-timeline.spec.ts`; each file with unique bytes appended):
  - `a member opens a photo, reads its camera, pages and downloads the original`:
    - upload `exif-orient6.jpg` and `no-offset.jpg`;
    - open the July 2023 tile;
    - `info-camera` contains `iPhone 15`;
    - press `ArrowRight` and the URL changes to the other id;
    - `page.waitForEvent('download')` on `viewer-download` gives `suggestedFilename()` equal to the uploaded name.
  - `a member plays an uploaded video`:
    - upload `clip.mp4`;
    - open its tile;
    - wait up to 90 s for `viewer-video` (reload the viewer while it shows processing);
    - `video.readyState >= 1` and `Math.round(video.duration) === 1`.
- [ ] **Step 2: Run** `pnpm e2e`. Expected: all scenarios pass in `chromium-en` and `chromium-ru`.
- [ ] **Step 3: Commit** `test(e2e): viewer, download and video playback`

### Task 10: Docs and full verification

**Files:**
- Modify:
  - `docs/architecture/backend.md`: section 4, the video pipeline, posters, the transcode job, concurrency, ffmpeg-static and `FFMPEG_PATH`; section 5, `video_720` live and `blob.video_error`; section 9, the four routes, and video via 302 with Range;
  - `docs/architecture/frontend.md`: the viewer as built;
  - `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`: A4 settled (presigned 302) and its deferrals;
  - `CLAUDE.md`: ffmpeg comes from `ffmpeg-static` with `pnpm install`, and `FFMPEG_PATH` overrides it.

- [ ] **Step 1:** Update the docs.
- [ ] **Step 2: Run** `pnpm lint && pnpm typecheck && pnpm build && pnpm test && pnpm e2e`. Expected: all exit 0.
- [ ] **Step 3: Manual smoke.**
  - Run `ps` first and stop no stray worker that this session did not start; report any.
  - Run the API, the worker and the web dev server.
  - Upload a phone video and photos.
  - Open the viewer, page with keys, open the panel, download, and play the video once its rendition is ready.
  - Run the nightly cleanup by hand (an `upload.cleanup` job) and see that old videos get posters and renditions.
- [ ] **Step 4: Commit** `docs: viewer and video in the architecture docs and roadmap`
