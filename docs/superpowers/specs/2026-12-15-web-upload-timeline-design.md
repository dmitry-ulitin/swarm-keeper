# A3: Web upload and timeline — design

Archive roadmap step A3 (`docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`). Depends on A1 (upload protocol) and A2 (previews).

## Intent

The owner's goal is that the family starts using the archive as soon as possible. After A3, a family member opens the web app, drops photos or a folder onto it, watches them upload, and finds them in the timeline grouped by month. Both languages work: en and ru.

Anything that doesn't serve that first use waits. The owner confirmed that resuming after the tab closes and virtual scrolling can come later, and the design keeps room for both (see "Left for later").

## Goals

- **API**
  - `GET /api/v1/timeline` returns the family's assets newest first, in cursor pages.
  - `GET /api/v1/timeline/summary` returns photo and video counts per month.
  - `GET /api/v1/assets/:id` returns one asset; processing tiles poll it, and A4's viewer will use it.
- **OpenAPI**
  - An OpenAPI spec is generated from the Nest controllers and committed.
  - `libs/web/api-client` holds TypeScript types generated from that spec.
  - CI fails if the committed spec is stale, and runs `oasdiff` against `main` to reject breaking changes.
- **Upload feature**
  - Files arrive by drag and drop, the file picker, or a whole folder.
  - SHA-256 is computed in a Web Worker.
  - The upload queue is an app-level RxJS service, with an `UploadItem` row per file on `/upload` and progress in the header.
- **Gallery feature**
  - `/` is the timeline: month groups with `PhotoTile`s in justified rows, loading the next page on scroll.
  - Tiles still processing update themselves.
- **Tests and CI**
  - A Playwright scenario: upload a photo, see its tile with a loaded preview, in `chromium-en` and `chromium-ru`.
  - The CI e2e job gets Garage, and the e2e run starts the worker.

## Non-goals (this step)

- **Upload**
  - No resuming after the tab closes or reloads: there is no IndexedDB queue. A file interrupted that way is picked again, and the server's dedup answers "exists" when its bytes were already verified.
  - No pause, and no batch-hash dedup endpoint: `POST /uploads` already answers `exists` per file.
- **Timeline**
  - No virtual scrolling and no year scrubber. The summary endpoint is built now, because the month headings use its counts.
  - No viewer: a tile click goes to `/photos/:id`, which A4 builds; in A3 the tile is not a link.
  - No selection mode and no favorites badge.
- **No new permissions or visibility controls.** Everything stays `family` until A6.

## Anti-goals

- **A preview URL that expires inside the page.** Tiles always use `/api/v1/assets/:id/thumb`, never a presigned URL.
- **A duplicate shown as an error.** A duplicate is a neutral "already in the archive".
- **A frozen tab while hashing a large video.** Hashing streams in a worker.
- **Showing what the caller may not see.** The timeline must never list another member's private asset, even though none exist before A6.

## Constraints

- Everything in `CLAUDE.md`'s Frontend invariants applies:
  - standalone, zoneless, OnPush;
  - signals, `httpResource` for simple reads, a SignalStore per feature provided on the lazy route;
  - RxJS only for the upload queue;
  - no literal text in templates, and Transloco per-feature `i18n/<feature>/en.json` and `ru.json` with ICU plurals;
  - tokens only, no fixed widths;
  - layers `data-access` / `feature` / `ui`, and features never import each other.
- The upload queue is app-level, because navigation must not stop it. It lives in `libs/web/core` or is provided at the app root by the upload feature; the plan picks one that satisfies Sheriff. The header shows its progress without the shell importing the feature.
- API routes follow the existing pattern: `@RequirePermission('asset', 'read')`, `@Family()` context, all queries inside `FamilyDb.run`, and `{ code, params }` errors.
- Changes to the existing API are additive.

## Approaches considered

**Scope** (the owner chose): a lean first version over the full `frontend.md` vision, with no IndexedDB resume and no virtual scrolling. Both are additive later.

- **Resume:** the server already keeps uploads and their parts (`GET /uploads/:id`, `POST /uploads/:id/parts`), so resume only needs the client to remember `uploadId` and finished parts.
- **Virtual scrolling:** the cursor paging and the row layout function stay; only the rendering changes.

**OpenAPI source** (my call). Three ways were considered:

- **Generate from Nest with `@nestjs/swagger` (chosen).**
  - Version 12.1.3 supports Nest 12.
  - Our controllers parse `body: unknown` by hand, so schemas are given explicitly: `@ApiBody`/`@ApiResponse` with schema objects or plain classes used only for documentation. There is no `class-validator`, and existing validation is unchanged.
  - The roadmap already calls for "built from Nest", and the decorators sit next to the code they describe.
- **A hand-written `openapi.yaml` with a contract test.** Rejected: it drifts from the code unless a test checks every route anyway.
- **No spec, hand-written web types.** Rejected: `oasdiff` in CI and the native app's contract both need the spec.

**Client generation** (my call). Three ways were considered:

- **`openapi-typescript`, types only (chosen).**
  - Web data-access code calls `httpResource`/`HttpClient` itself with generated types.
  - This fits signals and `httpResource` without a generated service layer.
- **`ng-openapi-gen`, Angular services.** Rejected: its generated services are Observable-based and duplicate what `httpResource` gives.
- **`orval`.** Rejected: too much tooling for six controllers.

**Timeline layout.** Justified rows of equal height, as `docs/design/components/PhotoTile/README.md` already specifies:

- tile height `tile-size`, or `tile-size-large` in large mode;
- width from the aspect ratio;
- gap `space-0`.

A square grid was the alternative. It was rejected because the component spec already settled it and the A2 thumbs are sized by height for this.

## API design

### `GET /api/v1/timeline?cursor=&limit=`

- **Permission:** `asset:read`.
- **Which assets:** the family's assets with `deleted_at is null`, visible to the caller (`visibility = 'family'` or `owner_id` = the caller).
- **Kinds:** `kind in ('photo', 'video')`, so documents stay out of the timeline.
- **Status:** assets in any status are included. Processing and failed assets show as tiles; a failed one shows the type icon.
- **Sort key:** the newest first by `coalesce(taken_at_local, file_modified_at, created_at)`, then `id` descending as a tiebreak.
  - The sort key must be a wall-clock `timestamp`. The two `timestamptz` fallbacks are converted at UTC (my call: the server has no viewer zone, and a fallback date is approximate anyway).
  - The builder decides between a stored generated column and an expression index. Paging must use an index on `(family_id, sort_key desc, id desc)`, not sort the family's rows per page.
- **Limit:** `limit` defaults to 200, max 500; anything else is `400 INVALID_REQUEST { field: 'limit' }`.
- **Cursor:** the cursor is opaque (base64url of the last row's sort key and id). A malformed one is `400 INVALID_REQUEST { field: 'cursor' }`.
- **Response:** `{ items: TimelineItem[], nextCursor: string | null }`, where `TimelineItem` is:
  - `id`, `kind` (`photo | video`), `status` (`processing | ready | failed`)
  - `width`, `height` (from the blob, null until processed), `durationMs`
  - `takenAt`: an object `{ local, offset }` or null, with `local` as the `YYYY-MM-DDTHH:mm:ss[.SSS]` text and `offset` in minutes or null
  - `sortAt`: the sort key as local text in the same format; the client groups by its year-month
  - `originalName`

### `GET /api/v1/timeline/summary`

- Same visibility and kind filter.
- Returns `{ months: [{ month: 'YYYY-MM', photos: number, videos: number }] }`, newest month first, grouped by the sort key's year-month.
- Used for month headings ("March 2024 · 214 photos"), so a heading is right before all its pages load.

### `GET /api/v1/assets/:id`

- Same visibility rules as the preview routes: not a UUID, deleted, or not visible means `404 NOT_FOUND`.
- Returns one `TimelineItem`. Tiles in `processing` poll it.

### Upload routes

These are unchanged and documented in the spec as they behave today. The client sends `fileModifiedAt` from `File.lastModified` as an ISO string with `Z`.

## OpenAPI

- A script, `pnpm openapi`, boots the Nest app's metadata without listening, produces the document, and writes `apps/api/openapi.json`, sorted and stable. A real database is not needed if the builder can avoid it; otherwise use the dev defaults.
- Every `/api/v1` route is described: health, me, sessions, invitations, uploads, previews, timeline, assets. Better Auth's `/api/auth/*` is out.
- The error shape `{ code, params }` is a shared component schema.
- `pnpm api-client:build` runs `openapi-typescript` on `openapi.json` into `libs/web/api-client/src/schema.ts` and re-exports helper types: `components['schemas']['TimelineItem']` as `TimelineItem`, and so on. The client is never edited by hand; `CLAUDE.md` already says so.
- CI (`check` job):
  - regenerate both files, then `git diff --exit-code` on them;
  - `oasdiff breaking` against the `openapi.json` on `main`'s merge base; any breaking change fails.
  - The first run, with no base file, passes.
- Existing hand-written web services may keep their local types. New code uses the generated ones.

## Web: upload feature (`libs/web/features/upload`)

- **Entry points**
  - An "Upload" button in the shell header, shown with `*skCan="['asset', 'create']"`. It opens the file picker, multiple files, `accept="image/*,video/*"`.
  - The `/upload` page has a drop zone plus "Choose files" and "Choose folder" (`webkitdirectory`).
  - Dropping files anywhere on the timeline also enqueues them, then shows a toast that links to `/upload`.
  - A dropped folder is walked with `webkitGetAsEntry`.
  - **Type by extension when the browser has none.** Browsers often report an empty `File.type` for HEIC on Windows and Linux, for camera RAW, and for some video containers. HEIC matters to the owner, so the queue fills the type from the file extension:
    - `heic`/`heif` → `image/heic`/`image/heif`;
    - `dng` → `image/x-adobe-dng`;
    - `cr2`, `cr3`, `nef`, `arw`, `raf`, `orf`, `rw2` → `image/x-<ext>`;
    - `mts`/`m2ts` → `video/mp2t`;
    - `mkv` → `video/x-matroska`;
    - `3gp` → `video/3gpp`.

    No server change is needed: the server accepts any `image/…` and `video/…`, and the worker recognises RAW by exiftool's `FileType` and HEIF by its `ftyp` header.
  - Files still not `image/*` or `video/*` after that are skipped, with a count in the summary ("3 files skipped: not photos or videos").
  - The extension table is unit-tested.
- **Queue service** (app-level, RxJS):
  - **Steps per file:** hash → init → (exists → Duplicate) | (upload parts → complete → poll status) → Done | Error.
  - **Hashing:** `hash-wasm` SHA-256 in a dedicated Web Worker, reading the `File` in 8 MiB chunks, with progress reported.
  - **Concurrency:** 2 files at once, 3 parts per file. Hashing is serialised: one worker, one file at a time.
  - **Part upload**
    - Each part is PUT to its presigned URL, and the `ETag` response header is read (dev CORS already exposes it).
    - A failure is retried 3 times with exponential backoff: 1 s, 4 s, 16 s.
    - A 403 from expired URLs triggers `POST /uploads/:id/parts` for fresh URLs once.
  - **Complete:** sends the parts with their ETags. Then the service polls `GET /uploads/:id` every 2 s until `done` or `failed`, for at most 10 minutes; after that it shows Done with "processing".
  - **Mapping server errors to `UploadItem` causes**, in plain words without codes:
    - network failure;
    - `UNSUPPORTED_MEDIA_TYPE` (415) → "this file type isn't supported";
    - file too large;
    - verification `HASH_MISMATCH` or `UPLOAD_INCOMPLETE` → "the upload was damaged, try again";
    - anything else → generic.
  - **Retry:** "Retry" restarts the file from the hash step, or from init if the hash is known.
  - **State:** exposed as signals for the UI: the items, the summary counts, and overall progress. The queue holds `File` objects in memory only.
  - **Leaving the tab:** while an upload is running, a `beforeunload` prompt warns that leaving stops the uploads.
- **`/upload` page:**
  - the summary line, "120 of 214 uploaded · 3 duplicates", with "Retry failed";
  - `UploadItem` rows per `docs/design/components/UploadItem/README.md`, minus "Pause" (there is no pause);
  - finished rows collapse into one.
- **Header:** while the queue is active, a compact progress indicator (a ring with a count) links to `/upload`.
- **Timeline refresh:** when a file reaches Done or Duplicate, the timeline store reloads from the top: pages are cheap, and it is simplest. The builder may insert instead, as long as order stays right.
- **Routes:** `/upload` is lazy, with a `canMatch` that requires `asset:create`. Viewers don't get the page.

## Web: gallery feature (`libs/web/features/gallery`)

- **Routing:** `/` (child of the shell) replaces `HOME_ROUTES`'s placeholder. The placeholder is deleted, and the auth feature stops exporting `HOME_ROUTES`.
- **`TimelineStore`** (SignalStore, provided on the route):
  - It loads the summary and the first page.
  - `loadMore()` is triggered by an `IntersectionObserver` sentinel near the bottom.
  - It keeps items in order and groups them by `sortAt` year-month.
  - It polls `GET /assets/:id` every 5 s for items in `processing` that are on screen, at most 20 at a time.
- **Layout:** a pure function `justify(items, containerWidth, rowHeight, gap) → rows` in `ui`, unit-tested.
  - Every row except a month's last is scaled to fill the width exactly.
  - The last row keeps `rowHeight`.
  - Items without dimensions count as square.
  - Rows recompute on container resize (ResizeObserver) and on size-mode change.
- **Month heading:** `title`-style month name via `Intl.DateTimeFormat` in the active locale, plus a `caption` line with counts from the summary as an ICU plural ("214 photos, 3 videos").
- **`PhotoTile`** per its component README:
  - `<img src=/api/v1/assets/:id/thumb?size=256>` with `srcset` of 256 and 512, `loading="lazy"`, and `alt` from the file name and date;
  - processing: placeholder plus "Processing…";
  - a video: a duration badge, and a placeholder until A4 brings video thumbs (the thumb route answers 404 `PREVIEW_UNAVAILABLE`, so the tile shows the type icon on `error`);
  - failed: the placeholder and a type icon.
- **Empty state:** `EmptyState` with "No photos yet" and, for members, an upload button.

## Tests

- **API (Vitest)**
  - The timeline returns newest first, with the fallback order (taken_at, then file date, then created_at).
  - Paging is stable across pages, including with equal sort keys.
  - Exclusions: deleted assets, another family's assets, another member's private assets, and documents.
  - Limit and cursor validation.
  - The summary counts per month and kind.
  - `GET /assets/:id` returns 404 for invisible assets.
  - A test checks that the timeline query uses the index: `EXPLAIN` shows no full sort, run over enough rows.
- **OpenAPI:** a test boots the generator and checks that every `/api/v1` controller route appears.
- **Web (Vitest)**
  - The `justify` layout.
  - The queue service with a fake API and a fake hasher: exists → Duplicate, retry backoff, error mapping, concurrency limits.
  - The timeline store: grouping and paging.
  - Tile states.
- **Playwright** (`chromium-en` and `chromium-ru`):
  - **Fresh bytes per run (my call).** Both locales share one seeded family, so the test uploads a copy of `exif-orient6.jpg` with a few unique bytes appended after the JPEG's end marker. The SHA-256 differs per run, the EXIF date and month heading stay the same, and the run never hits dedup.
  - **The scenario:** the owner signs in, uploads that copy through the picker, sees it Done on `/upload`, goes to `/`, and sees the tile with a preview, `naturalWidth > 0`, under the month heading in that locale.
  - The e2e `webServer` adds the worker.
  - The CI e2e job adds Garage, init and `s3:cors`, as the `check` job does.

## Left for later

- **Resume after close (IndexedDB queue):** in a later step, when a large import shows the need.
- **Virtual scrolling and the year scrubber:** when a family's timeline gets large enough to feel slow. The summary endpoint already exists for the scrubber.
- **Pause:** not needed for this step's use.

## Left to the builder

- **Sort key:** a generated column or an expression index, and how the migration backfills it.
- **Where the app-level queue lives** for Sheriff.
- **Exact spec generation script mechanics.**
- **Mockups:** `docs/design/mockups/gallery/timeline.html` and `docs/design/mockups/upload/queue.html`, built from `bundle.css` like the existing mockups, before the UI tasks. The owner can react to them in review.
