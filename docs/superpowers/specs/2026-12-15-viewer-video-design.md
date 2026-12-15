# A4: Viewer and video — design

Archive roadmap step A4 (`docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`). Depends on A2 (previews, worker) and A3 (timeline, OpenAPI, gallery feature).

## Intent

The owner wants the family using the archive as soon as possible. A4 is the last product step before deployment (A5).

After A4, a family member clicks a tile and sees the photo full screen. They can:
- page through neighbouring photos with arrows, keys or a swipe;
- open a panel that says when and with what the photo was taken, and who uploaded it;
- download the original.

Videos play in the browser, and video tiles get a preview frame instead of a type icon. The aim is comfortable viewing of the family archive, not a feature list.

## Decisions by the owner

- **The viewer has an information panel.** It shows date and time, camera, size, file name, and who uploaded it. The other options were a bare viewer, or the panel plus a map; the map waits for its own step.
- **ffmpeg comes from the npm package `ffmpeg-static`, not from the system.** This keeps A2's rule that `pnpm install` is the whole setup on the dev machine and in CI. A5 may switch to a system ffmpeg if the deployment image has one.
- **Scope as played back and confirmed** ("всё так"):
  - **Viewer:**
    - a full-screen viewer over the timeline at `/photos/:id`;
    - Back and Esc close it, and the timeline keeps its place;
    - ← → keys, on-screen arrows and swipe page through photos, with neighbours preloaded;
    - photos show `preview_1440`, and "Download" saves the original under its original name;
    - no zoom.
  - **Information panel:** date and time with the offset when known, camera and lens, dimensions and file size, file name, and who uploaded it. No GPS.
  - **Video:**
    - the worker makes a 720p H.264 rendition and a poster frame;
    - video tiles get previews from the poster;
    - until the rendition is ready, the viewer shows the poster and "Video is processing";
    - videos uploaded before A4 are queued by the nightly cleanup;
    - one transcode at a time per worker.

## Goals

- **API**
  - `GET /api/v1/assets/:id/details`: the information panel's data.
  - `GET /api/v1/assets/:id/neighbors`: the previous and next asset in timeline order.
  - `GET /api/v1/assets/:id/original`: a 302 to a presigned download of the original, saved under the original name.
  - `GET /api/v1/assets/:id/video`: a 302 to a presigned URL of the `video_720` rendition.
- **Worker**
  - Videos get a poster frame, from which `thumb_256`, `thumb_512` and `preview_1440` are made exactly as for photos.
  - A separate job transcodes `video_720`.
- **Web**
  - A viewer route `/photos/:id` in the gallery feature, over the timeline.
  - Timeline tiles become links to it.
- **Design**
  - A viewer mockup in `docs/design/mockups/gallery/viewer.html`, desktop and phone, with the panel open.
- **Tests**
  - Unit and integration tests for the routes, the worker steps and the viewer.
  - A Playwright scenario in `chromium-en` and `chromium-ru`:
    - open a photo, page to the next one, read the camera in the panel, download the original;
    - open an uploaded video and see it play.

## Non-goals (this step)

- No zoom or pinch-zoom, no slideshow, no rotate, edit, delete, favourite or share actions. Delete and the trash come in A6.
- No map and no GPS in the panel.
- No editing of the capture date or any metadata.
- No adaptive streaming (HLS/DASH) and no several renditions: one 720p MP4.
- No playback of the original video file in the viewer. The original is only downloadable.
- No viewer for documents (A8).
- No virtual scrolling or year scrubber (still deferred from A3).

## Anti-goals

- **Presigned URLs never end up in HTML or in the API's JSON.** Clients use the stable `/api/v1/assets/:id/...` URLs, and the API redirects. This is the existing preview rule, extended to video and downloads.
- **The viewer never shows another member's private asset**, and neither does the panel. Neighbours never skip into, or reveal, assets the caller cannot see.
- **A long transcode must not hold up photos.** Photos must not wait behind videos.
- **Re-running any job is harmless** (the existing idempotency rule).

## Constraints

- All CLAUDE.md invariants:
  - `FamilyDb.run` for family data;
  - errors as `{ code, params }`;
  - additive `/api/v1` changes with `operationId` and `@ApiErrors`, and `pnpm openapi && pnpm api-client:build`;
  - no literal text in templates, en and ru keys with ICU plurals, `Intl` for dates, numbers and sizes;
  - tokens only, no fixed widths;
  - zoneless, OnPush, signals;
  - feature layers `data-access`, `feature`, `ui`; features never import each other.
- **Permissions.** Viewing, details, neighbours, download and video need `asset:read`, like the previews. Visibility is `visibleAssets`: live, and either family-shared or the caller's own.
- **Storage keys follow `backend.md`:**
  - `families/{familyId}/blobs/{blobId}/video_720.mp4`;
  - the poster's derivatives use the existing `thumb_256.webp`, `thumb_512.webp` and `preview_1440.webp` keys.
- **ffmpeg-static:**
  - pinned exactly (5.3.0, or the newest the release-age guard accepts);
  - a dependency of the API and the worker, since the worker compiles API sources;
  - its install script allowed in `allowBuilds`;
  - the binary path comes from the package, overridable by `FFMPEG_PATH`.
- **Uploads go up to 20 GiB** (`UPLOAD_MAX_BYTES`). Transcoding therefore streams to and from temporary files on disk, never holds a video in memory, and cleans up after itself.

## Approaches considered

### Video delivery (the roadmap's open question)

1. **302 to a presigned URL** (chosen).
   - `/assets/:id/video` checks access and redirects, like the previews.
   - S3 and Garage serve byte ranges on presigned GETs, so seeking works.
   - The bytes never pass through the API.
   - The URL lives 6 hours instead of 1, so a long film doesn't expire mid-watch.
   - Verify Range support against Garage in a test.
2. **A Range proxy in the API.**
   - The URL never expires during playback.
   - Every byte of every video flows through Node, which costs CPU and bandwidth, and needs its own Range handling.
   - Not worth it while the 302 works.

### Where the viewer gets its neighbours

1. **Ask the server** (chosen; the builder's call, stated to the owner with this document).
   - `GET /assets/:id/neighbors` returns `{ previous, next }` by the timeline's sort key.
   - It is correct for a link opened cold and deep in the timeline, and it needs no shared state.
   - It costs one small request per step. Prefetching the next pair hides it.
2. **Read the timeline store's loaded items.**
   - No requests while paging inside what is loaded.
   - Still needs (1) at the edges and for a link opened cold, so it is two code paths.

### When video processing ends

1. **Two jobs** (chosen).
   - `asset.process-blob` reads metadata and makes the poster derivatives, then marks the asset ready, just as fast as for a photo.
   - It then queues `asset.transcode-video`, which runs at most one at a time per worker and writes `video_720`.
   - Tiles get a preview quickly, and a long transcode blocks no photo.
2. **One job doing everything.**
   - Simpler.
   - A 20-minute transcode would hold one of the two processing slots, leave the tile as "Processing" all the while, and delay photos uploaded behind it.

## API design

All routes are under `/api/v1`, need a session and `asset:read`, and see only visible assets. An asset the caller cannot see is `404 NOT_FOUND`.

### `GET /assets/:id/details` → `AssetDetails`

```
{
  id, kind, originalName,
  takenAt: { local, offset } | null,      // same shape as the timeline
  fileModifiedAt: string | null,           // ISO instant
  uploadedAt: string,                      // asset.created_at, ISO instant
  uploadedBy: { name: string } | null,     // null when the uploader's account is gone
  mime, size,                              // size in bytes (number)
  width, height, durationMs,               // as displayed; null when unknown
  camera: { make, model, lens } | null,    // photo_meta; null when none of the three is known
  video: { status: 'processing' | 'ready' | 'failed' } | null   // null for photos
}
```

- `uploadedBy` reads `user.name` through `asset.owner_id`. Members of one family see each other's names already, on the members page.
- `video.status`:
  - `ready` when the `video_720` derivative exists;
  - `failed` when the transcode gave up;
  - otherwise `processing`.

### `GET /assets/:id/neighbors` → `{ previous: string | null, next: string | null }`

- These are the ids just before and just after the asset in the timeline's order: `sort_at desc, id desc`, over visible live photos and videos.
- "Previous" is newer and "next" is older, as the timeline reads top to bottom.
- Both use the same keyset row comparison and partial index as the timeline. A test pins equal sort keys.

### `GET /assets/:id/original` → 302

- It redirects to a presigned GET of the original with `ResponseContentDisposition: attachment; filename="<ascii fallback>"; filename*=UTF-8''<percent-encoded originalName>`.
- The URL lives 1 hour.
- It answers `Cache-Control: private, no-store`, because the redirect carries a per-request filename and should not be reused.
- No audit event: a download changes nothing.

### `GET /assets/:id/video` → 302

- It redirects to a presigned GET of `video_720.mp4` (`video/mp4`). The URL lives 6 hours.
- The redirect gets `Cache-Control: private, max-age=18000`, shorter than the URL's life, like the previews.
- Errors:
  - not a video: `404 NOT_A_VIDEO`;
  - rendition not made yet: `404 VIDEO_NOT_READY`;
  - transcode failed: `404 VIDEO_UNAVAILABLE`.

### `GET /assets/:id` and the timeline

- They are unchanged. A video tile's thumb now resolves once the poster exists, so A3's "type icon on 404" path stays only for failed assets.

## Worker design

### Poster (in `asset.process-blob`, videos only)

1. Write the original to a temporary file (streamed from storage).
2. Take one frame with ffmpeg at `min(1 s, duration / 2)` (0 s when the duration is unknown). A 1-second clip has no frame at exactly 1 s. ffmpeg applies the track rotation by default, so the frame is upright.
3. Write the frame as a PNG to a temporary file.
4. Feed the PNG to the existing `renderDerivatives`: `thumb_256`, `thumb_512` and `preview_1440`, WebP, by the same rules as photos.
5. If ffmpeg cannot read the video, the blob fails with `CORRUPT_FILE`, as an unreadable photo does. A spawn error or a timeout is retried, as other errors are.
6. When the derivatives are stored, queue `asset.transcode-video` for the blob in the same transaction that settles it. The asset becomes `ready`.

### Transcode (`asset.transcode-video`, new job)

- **Concurrency:** at most one per worker. pg-boss work options give this job one slot of its own, separate from `asset.process-blob`'s two.
- **Settings:**
  - H.264 (`libx264`, `-preset veryfast -crf 23`, `yuv420p`);
  - AAC 128 kb/s, or no audio track if the source has none;
  - `-movflags +faststart`;
  - scaled so the shorter side is at most 720 px, never upscaled, even dimensions, rotation applied.
  - All of this lives in one function, so the numbers can be tuned.
- **Files:**
  - read the original from a temporary file and write the MP4 to another;
  - upload it by streaming. `BlobStorage.put` takes a whole `Uint8Array` today, so add a streaming upload to `BlobStorage` and its S3 implementation, for example `@aws-sdk/lib-storage`'s `Upload`, pinned like the other AWS packages. The test file-system implementation gets the same method;
  - read the original by streaming to a temporary file (add `BlobStorage` streaming read if missing);
  - record a `blob_derivative` row (`video_720`, `video/mp4`, size, width, height) idempotently: insert, or update on the unique `(blob_id, kind)`;
  - temporary files are removed in `finally`.
- **Limits:**
  - the job's expiry is 6 hours;
  - a video ffmpeg rejects fails the rendition, not the asset. The asset stays `ready` with its poster, and `details.video.status` becomes `failed`.
  - Record that failure somewhere the API can read. The builder picks the place; a `blob.video_error` column or a derivative-status row are both fine.
- **Retries:** like `asset.process-blob`, with backoff; a decode failure is permanent.

### Existing videos

- The nightly cleanup (`upload.cleanup`) queues `asset.transcode-video` for ready video blobs that have no `video_720`, no recorded rendition failure, and no waiting or running job.
- **Posters for videos processed in A2** (designer's call, after the builder check):
  - `asset.process-blob` cannot make them: it returns early unless the blob is `pending`.
  - So `asset.transcode-video` starts with a poster step when the blob has no `thumb_256`, using the same poster code as `process-blob`. It only adds derivatives: it touches neither the blob's status, nor `photo_meta`, nor the asset's capture time.
  - Old videos therefore get their poster and their rendition from one queued job.
- **A video that ffmpeg cannot read in that job** fails the rendition only (the transcode rule). The asset stays `ready` and its tile keeps the type icon. The `CORRUPT_FILE` rule applies only in `process-blob`, to new uploads.

## Web design (gallery feature)

### Route and layout

- `/photos/:id` is a child of the gallery route. The timeline page holds a `<router-outlet>`, and the viewer renders in it as a fixed full-viewport overlay above the timeline. The timeline stays rendered beneath, so its scroll position and loaded pages survive.
- The viewer uses the page's `TimelineStore` only for one thing: closing returns to the timeline without reloading it.
- Opening a link cold renders the timeline from page one beneath.
- Closing navigates back if the viewer was entered from the timeline; otherwise it goes to `/`.
- Paging replaces the URL (`replaceUrl`), so Back leaves the viewer instead of stepping through every photo seen.
- Tiles become `<a routerLink="/photos/:id">` with the existing accessible label. That is a change to `PhotoTile`'s host markup in `ui`, or a link wrapper in the page; the builder picks.

### Viewer

- **Accessibility:** `role="dialog"`, `aria-modal`, labelled by the date. Focus moves in on open and returns to the tile on close.
- **Dark surface:** `--scrim` / viewer tokens, `--on-viewer` text, as in the design system. Add tokens to `tokens.json` if missing.
- **Top bar:** close, the date (`Intl`, the asset's local time, the offset when known), "Information" toggle, "Download".
  - Download is a link to `/api/v1/assets/:id/original`. The browser follows the 302 and saves the file.
- **Photo:**
  - `<img>` from `/api/v1/assets/:id/preview`, which already exists (`preview_1440`), fitted to the viewport (`object-fit: contain`).
  - The placeholder with a type icon on error, as tiles have.
- **Video:**
  - `<video controls playsinline preload="metadata" poster="…/preview">` with `src="/api/v1/assets/:id/video"` once `details.video.status` is `ready`.
  - While it is `processing`, the poster and "Video is processing"; the viewer polls details every 5 s while open.
  - When it is `failed`, the poster and "This video can't be played here. Download it to watch."
- **Paging:**
  - on-screen ‹ › buttons, hidden at the ends;
  - ← → keys, Esc to close, I to toggle the panel;
  - horizontal swipe through pointer events: a threshold of a quarter of the width, ignored while a video's controls are being dragged.
  - The next and previous previews are preloaded (`new Image()`) and their neighbours fetched ahead.
- **Information panel:**
  - beside the media on wide screens, a bottom sheet on narrow ones;
  - rows only for known values;
  - dates through `Intl` in the interface language, size through the existing byte formatter;
  - "Uploaded by" shows the name, or "Former member" when `uploadedBy` is null;
  - open or closed is remembered for the session (a signal in a root service, or `sessionStorage`; the builder picks).
- **State:**
  - a `ViewerStore` (SignalStore) provided on the viewer route, holding current id, details, neighbours and the panel state;
  - `httpResource` is fine for details if simpler.
- **i18n:** keys under the gallery scope (`gallery.viewer.*`), en and ru, ICU where counts appear.

### Mockup

- `docs/design/mockups/gallery/viewer.html` in the existing fragment style: desktop with the panel open, and a 360 px phone with the bottom sheet.
- Checked at 360 px for overflow, as the A3 mockups were.

## Tests

- **API:**
  - details, neighbors, original and video for owner, family member, another member's private asset (404), another family (404), deleted (404) and a viewer role (allowed);
  - neighbours at both ends and across equal sort keys;
  - the original's `Content-Disposition` with a Cyrillic file name;
  - video 404 codes for not a video, not ready and failed;
  - a ranged GET (`Range: bytes=0-99` → 206) on the presigned video URL against Garage.
- **Worker** (using the fixtures `clip.mp4` and `clip-portrait.mp4`):
  - the poster's derivatives exist with the portrait clip upright;
  - the transcode writes an MP4 with H.264, the short side ≤ 720, and faststart;
  - an unreadable video (a truncated fixture) fails `CORRUPT_FILE`;
  - a transcode failure leaves the asset ready and the rendition failed;
  - re-running either job changes nothing;
  - the cleanup queues the right blobs.
- **Web (Vitest):**
  - the viewer's keyboard and swipe paging and the URL replacement;
  - the ends hiding arrows;
  - the panel rows in en and ru, with unknown values omitted;
  - the three video states;
  - no literal text in templates.
- **E2E (both locales):**
  - upload two photos (unique bytes) and open one from the timeline;
  - check the panel shows "Apple iPhone 15";
  - press → and see the other;
  - click Download and check the suggested file name;
  - upload `clip.mp4`, open it, wait for the video to be ready and check `video.readyState ≥ 1` and a duration of about 1 s.
  - The e2e worker already runs, and ffmpeg-static installs with `pnpm install`.
  - Playwright's own Chromium (1.65.1, the one the projects use) answers `probably` to `canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"')`. This was checked while writing this design, so the scenario checks real playback without installing Google Chrome.

## Docs to update

- **`backend.md`:**
  - section 4: the video pipeline, posters, transcode job and concurrency, ffmpeg-static, `FFMPEG_PATH`;
  - section 6 or 9: the new routes, and video via 302 with Range;
  - section 5: `video_720` is live.
- **`frontend.md`:** the viewer as built: neighbours from the server, no zoom, panel.
- **The roadmap:** A4 settled (presigned 302), and what is deferred.
- **CLAUDE.md:** ffmpeg-static comes with `pnpm install`, and `FFMPEG_PATH` overrides it.

## Left for later

- Zoom, slideshow, map and GPS, metadata editing, delete from the viewer (A6).
- Multiple renditions or HLS; hardware encoding; trimming.
- Playing originals that browsers can decode, without the rendition.

## Left to the builder

- Where a rendition failure is recorded (see Worker design).
- The tile link: a host change in `PhotoTile` or a wrapper.
- How the panel's open state persists for the session.
- The exact ffmpeg flags beyond those fixed above, as long as the tests' properties hold.
- The temporary-directory location (`os.tmpdir()` unless `TMPDIR` is set).
