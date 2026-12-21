# A10a Download photos and albums as a ZIP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member selects photos in the timeline or an album (or takes a whole album), picks Originals or JPEG, and gets one ZIP that the worker builds in the background; the ZIP also waits on a new Settings → Downloads tab for 7 days.

**Architecture:** A new API module `exports` owns the `export` table (family RLS, rows readable only by their requester), the routes under `/api/v1/exports`, two pg-boss lanes (`export.build`, `export.build-large`) and a nightly cleanup. The build job re-checks visibility with the requester's context, reads originals one at a time, converts to JPEG through a new media helper in the assets module (HEIC via `HeifDecoder`, RAW via the embedded JPEG, metadata copied by exiftool), and streams a stored (uncompressed) ZIP with `yazl` into `BlobStorage.putStream`. On the web, `DownloadHub` in web-core is the bus (like `UploadHub`); a new feature `downloads` owns the dialog, the `ExportQueue` that polls, the snack-bar indicator mounted in the shell, and the Settings → Downloads page.

**Tech Stack:** Kysely migrations, PostgreSQL 18 RLS, pg-boss, NestJS, sharp, libheif-js (existing `HeifDecoder`), exiftool-vendored, `yazl` (ZIP writer), `yauzl` (tests only), Vitest; Angular 22 + Material + Transloco; Playwright.

**Spec:** `docs/superpowers/specs/2026-12-21-download-zip-design.md`

## Global Constraints

- Limits: `EXPORT_MAX_ITEMS = 5000`, `EXPORT_MAX_BYTES = 50 * 2 ** 30` (sum of originals' `blob.size` the caller sees); over → `422 EXPORT_TOO_LARGE { maxItems: 5000, maxBytes: 53687091200 }`. Nothing visible → `422 EXPORT_EMPTY`. `EXPORT_MAX_ACTIVE = 3` exports in `queued`/`building` per requester; more → `429 EXPORT_BUSY`. Not ready → `409 EXPORT_NOT_READY`. Missing or another member's → `404 EXPORT_NOT_FOUND`. Errors are `{ code, params }`.
- Lanes: `items <= 200 && bytes <= 2 * 2 ** 30` → queue `export.build`, else `export.build-large`; each worked with `{ concurrency: 1 }`; send options `{ retryLimit: 2, retryBackoff: true, expireInSeconds: 6 * 60 * 60 }`.
- Retention: ready ZIPs kept **7 days** (`expires_at = ready_at + 7 days`); failed/cancelled rows deleted 7 days after `updated_at`. Cleanup queue `export.cleanup`, cron `'37 3 * * *'` (UTC). ZIP objects are deleted through `orphan_object` + `PurgeService.sweep`, never directly from a transaction.
- Storage key: `exports/<familyId>/<exportId>.zip`, written to `export.storage_key` when the build starts.
- ZIP: flat; entries ordered `sort_at asc, id asc`; stored (no compression); ZIP64 when needed (yazl decides); entry name = `original_name` cleaned of `/`, `\`, control chars, leading dots; duplicates get ` (2)`, ` (3)` before the extension, compared case-insensitively; JPEG-converted entries get `.jpg`. Entry mtime = `sort_at` read as local wall time; before 1980-01-01 → 1980-01-01 00:00 (DOS limit). No EXIF date is invented.
- File name: album → album title cleaned like an entry name + `.zip` (empty after cleaning → `album.zip`); selection → `photos-YYYY-MM-DD.zip` from `created_at` in UTC. Served with the existing `contentDisposition(name, 'attachment')`.
- JPEG mode: HEIC/HEIF → decode + sharp JPEG `quality: 92`, `mozjpeg: false`, chroma default; RAW → embedded JPEG made upright; any `image/*` other than `image/jpeg`, `image/png` → sharp JPEG `quality: 92` (upright by EXIF). Then exiftool copies all tags from the original and sets `Orientation` to 1. Videos, PDFs, JPEG, PNG unchanged. A conversion that throws → the original goes in, `kept_original += 1`.
- Visibility: an export holds only assets `visibleAssets(trx, requesterCtx)` returns at build time; every route filters `user_id = ctx.userId`; routes need `asset:read` (viewers included).
- No audit events for exports.
- Templates hold no literal text; tokens only (no raw colours/px); no `::ng-deep`, `!important`, `.mat-mdc-*`/`.mdc-*` overrides; no fixed widths. Sizes via `formatFileSize`/`FileSizePipe` (web-ui), dates via `Intl`.
- Copy (exact). `apps/web/src/i18n/gallery/{en,ru}.json`: `selection.download` "Download" / "Скачать"; `album.download` "Download album" / "Скачать альбом". `apps/web/src/i18n/en.json`/`ru.json` (shell): `shell.tabs.downloads` "Downloads" / "Выгрузки". New scope `apps/web/src/i18n/downloads/{en,ru}.json`:
  - `dialog.title`: en `"Download {count, plural, one {# item} other {# items}}"`, ru `"Скачать {count, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}"`
  - `dialog.counting`: `"Counting…"` / `"Считаем…"`
  - `dialog.summary`: en `"{count, plural, one {# item} other {# items}} · {size}"`, ru `"{count, plural, one {# файл} few {# файла} many {# файлов} other {# файла}} · {size}"`
  - `dialog.original`: `"Originals"` / `"Оригиналы"`; `dialog.originalHint`: `"Every file exactly as it was uploaded"` / `"Каждый файл точно таким, каким его загрузили"`
  - `dialog.jpeg`: `"JPEG (for printing)"` / `"JPEG (для печати)"`; `dialog.jpegHint`: `"HEIC and RAW photos become JPEG and keep their date and place; videos stay as they are"` / `"Фото HEIC и RAW станут JPEG и сохранят дату и место съёмки; видео останутся как есть"`
  - `dialog.start`: `"Download"` / `"Скачать"`; `dialog.cancel`: `"Cancel"` / `"Отмена"`
  - `errors.EXPORT_TOO_LARGE`: `"Too much for one archive: at most {maxItems} files and {maxSize}. Select fewer."` / `"Слишком много для одного архива: не больше {maxItems} файлов и {maxSize}. Выберите меньше."`
  - `errors.EXPORT_BUSY`: `"Three archives are already being prepared. Wait until one is ready."` / `"Уже готовятся три архива. Дождитесь, пока один будет готов."`
  - `errors.EXPORT_EMPTY`: `"There is nothing here to download."` / `"Здесь нечего скачивать."`
  - `errors.unknown`: `"Could not start the download. Try again."` / `"Не удалось начать скачивание. Попробуйте ещё раз."`
  - `snack.queued`: `"Waiting in line…"` / `"В очереди…"`; `snack.building`: `"Preparing the archive… {done} of {total}"` / `"Готовим архив… {done} из {total}"`; `snack.cancel`: `"Cancel"` / `"Отменить"`
  - `snack.ready`: `"Archive ready"` / `"Архив готов"`; `snack.failed`: `"Could not prepare the archive"` / `"Не удалось подготовить архив"`; `snack.open`: `"Downloads"` / `"Выгрузки"`
  - `notes.skipped`: en `"{count, plural, one {# file no longer available} other {# files no longer available}}"`, ru `"{count, plural, one {# файл больше недоступен} few {# файла больше недоступны} many {# файлов больше недоступны} other {# файла больше недоступны}}"`
  - `notes.keptOriginal`: en `"{count, plural, one {# file kept as original} other {# files kept as originals}}"`, ru `"{count, plural, one {# файл оставлен оригиналом} few {# файла оставлены оригиналами} many {# файлов оставлены оригиналами} other {# файла оставлены оригиналами}}"`
  - `page.empty`: `"Nothing here yet. Select photos in the timeline or open an album to download them."` / `"Пока пусто. Выберите фото в ленте или откройте альбом, чтобы скачать их."`
  - `page.items`: en `"{count, plural, one {# item} other {# items}} · {format}"`, ru `"{count, plural, one {# файл} few {# файла} many {# файлов} other {# файла}} · {format}"`; `page.format.original` `"Originals"` / `"Оригиналы"`; `page.format.jpeg` `"JPEG"` / `"JPEG"`
  - `page.state.queued`: `"Waiting in line"` / `"В очереди"`; `page.state.building`: `"Preparing… {done} of {total}"` / `"Готовится… {done} из {total}"`; `page.state.ready`: `"Ready until {date}"` / `"Хранится до {date}"`; `page.state.failed`: `"Could not be prepared"` / `"Не удалось подготовить"`; `page.state.cancelled`: `"Cancelled"` / `"Отменено"`
  - `page.download` `"Download"` / `"Скачать"`; `page.delete` `"Delete"` / `"Удалить"`; `page.cancel` `"Cancel"` / `"Отменить"`
- After API route changes: `pnpm openapi && pnpm api-client:build`, commit both. After migrations: `pnpm db:types`, commit `schema.ts`. New runtime deps pinned exactly, listed in `apps/api/package.json` and `apps/worker/package.json`.
- Commits: Conventional Commits, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- A family photo made private by its owner (or trashed) after another member asked for it must not be in the ZIP. → Task 4 test "a file made private or trashed after the request is skipped".
- Two files named `IMG_0001.HEIC` and `img_0001.heic`, a name with `/` or `..\`, and a HEIC beside a JPEG of the same base name in JPEG mode → distinct, safe entry names. → Task 3 unit "entry names" and Task 4 test.
- Cancel while building → the partial multipart upload is aborted, status `cancelled`, `/file` answers 404/409, no orphaned ZIP. → Task 4 test "cancel mid-build".
- A worker killed mid-build retries from zero: `done` restarts, the ZIP holds each file once. → Task 4 test "a second attempt starts over".
- Another member, even the family owner, asking for someone's export (`GET`, `/file`, `DELETE`) → 404, and the list never shows it. → Task 2 security test.

---

### Task 1: Data — the `export` table

**Files:**
- Create: `apps/api/migrations/<timestamp>_exports.ts` (via `pnpm db:new exports`)
- Modify (generated): `apps/api/src/database/schema.ts` (`pnpm db:types`)
- Modify: `apps/api/src/modules/assets/archive-tables.spec.ts` (add `export` to `ARCHIVE_TABLES`)

**Interfaces:**
- Produces: table `export (id uuid pk default uuidv7(), family_id uuid not null fk organization, user_id text not null fk "user" on delete cascade, kind text check in ('selection','album'), album_id uuid null fk album on delete set null, name text not null, format text check in ('original','jpeg'), asset_ids uuid[] not null, status text not null default 'queued' check in ('queued','building','ready','failed','cancelled'), done int not null default 0, total int not null, skipped int not null default 0, kept_original int not null default 0, bytes bigint not null (originals at request), size bigint null (ZIP), storage_key text null, error text null, created_at timestamptz default now(), updated_at timestamptz default now(), ready_at timestamptz null, expires_at timestamptz null)`; `select enable_family_rls('export')`; index `(family_id, user_id, created_at desc)`. Kysely: `export`, `assetIds`, `keptOriginal`, `storageKey`, `readyAt`, `expiresAt`. (Check the `user.id` column type in `schema.ts` and match it.)

- [ ] **Step 1: Add `export` to `ARCHIVE_TABLES`** in `archive-tables.spec.ts`; run `pnpm --filter @swarm-keeper/api test -- archive-tables` → FAIL (no such table).
- [ ] **Step 2: Write the migration** (up and down), `pnpm db:migrate`, `pnpm db:types`.
- [ ] **Step 3: Run** `pnpm --filter @swarm-keeper/api test -- archive-tables` → PASS; `pnpm db:migrate:down && pnpm db:migrate` → both succeed.
- [ ] **Step 4: Commit** `feat(api): an export table for ZIP downloads`.

---

### Task 2: API — requesting, reading and deleting exports

**Files:**
- Create: `apps/api/src/modules/exports/{index.ts,exports.module.ts,exports.controller.ts,exports.service.ts,export-input.ts,export-limits.ts,openapi.ts,exports.spec.ts}`
- Modify: `apps/api/src/app.module.ts` (import `ExportsModule`), `apps/api/src/openapi/openapi.ts` (`...EXPORTS_SCHEMAS`), `apps/api/src/modules/albums/index.ts` (export `visibleAlbums`), `apps/api/src/modules/assets/index.ts` (export `contentDisposition`, `orphanKeys`), `apps/worker/src/worker.module.ts` (import `ExportsModule`)
- Modify (generated): `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`
- Modify: `docs/architecture/backend.md` (an "Exports (A10a)" bullet: routes, limits, lanes, retention, requester-only), `docs/architecture/authentication.md` (who downloads: every role that sees a photo; `archive:export` stays for A10b)

**Interfaces:**
- Consumes: Task 1 table; `visibleAssets` (assets), `visibleAlbums` (albums), `contentDisposition` (export it from `assets/index.ts`), `BLOB_STORAGE`, `JobsService`.
- Produces:
  - `export-limits.ts`: `EXPORT_MAX_ITEMS`, `EXPORT_MAX_BYTES`, `EXPORT_MAX_ACTIVE`, `EXPORT_BUILD = 'export.build'`, `EXPORT_BUILD_LARGE = 'export.build-large'`, `EXPORT_CLEANUP = 'export.cleanup'`, `EXPORT_RETRY`, `EXPORT_KEEP_DAYS = 7`, `laneFor(items: number, bytes: number): string`, `exportKey(familyId: string, id: string): string`, `interface BuildExportJob { familyId: string; userId: string; exportId: string }`.
  - `export-input.ts`: `parseExportInput(body: unknown): { target: { assetIds: string[] } | { albumId: string }; format: 'original' | 'jpeg' }` (exactly one target; 1..5000 unique UUIDs; 400 `INVALID_INPUT` otherwise — follow `album-input.ts`), `parseEstimateInput(body)` → `{ target }`.
  - `ExportsService`: `estimate(ctx, target): Promise<{ items: number; bytes: number }>`, `create(ctx, input): Promise<ExportView>`, `list(ctx): Promise<{ items: ExportView[] }>`, `get(ctx, id): Promise<ExportView>`, `fileUrl(ctx, id): Promise<string>`, `remove(ctx, id): Promise<void>`.
  - Schema `Export` = `ExportView { id, kind, name, format, status, done, total, skipped, keptOriginal, size: number|null, error: string|null, createdAt, readyAt: string|null, expiresAt: string|null }`; `ExportInput`, `ExportEstimateInput`, `ExportEstimate { items, bytes }`, `ExportList { items }`.
  - Routes (`@RequirePermission('asset', 'read')`, `operationId`s): `POST /exports/estimate` (`estimateExport`, 200), `POST /exports` (`createExport`, 201), `GET /exports` (`listExports`), `GET /exports/:id` (`getExport`), `GET /exports/:id/file` (`downloadExport`, 302), `DELETE /exports/:id` (`deleteExport`, 204).
  - Resolution: `assetIds` → `visibleAssets(trx, ctx).where('id','in',ids)` joined to `blob` for `size`, ordered `sort_at, id`; `albumId` → `visibleAlbums` (404 `ALBUM_NOT_FOUND` if not seen) then its `album_asset` rows through `visibleAssets`. `create` stores the resolved ids (not the requested ones) in `asset_ids`, `total = ids.length`, `bytes`, `name` (Global Constraints), and sends one job to `laneFor(...)` in the same transaction.
  - `remove`: `queued`/`building` → `status = 'cancelled'` (the job notices); `ready`/`failed`/`cancelled` → delete the row and park `storage_key` with `orphanKeys` (export it from `assets/index.ts`).

- [ ] **Step 1: Write the failing tests** in `exports.spec.ts` (use `startArchiveApp`, `peopleKit`; `seed` assets with `size`):
  - `it('estimates what the caller sees: own private and family files, not another member\'s private one')` → `{ items: 2, bytes }`.
  - `it('estimates a whole album through visibility')`; `it('an album the caller cannot see is 404')`.
  - `it('refuses more than 5000 items or 50 GiB with EXPORT_TOO_LARGE and its params')` (seed one asset with `size: 51 * 2**30`).
  - `it('refuses a set the caller sees nothing of with EXPORT_EMPTY')`.
  - `it('creates a queued export with the resolved ids, the name and one job on the small lane')` (assert `pgboss.job where name = 'export.build'`); `it('a large set goes to export.build-large')` (201 items).
  - `it('names an album export after the album and a selection after the day')` (`/photos-\d{4}-\d{2}-\d{2}\.zip/`).
  - `it('a fourth active export is EXPORT_BUSY')`.
  - `it('lists only the caller\'s exports, newest first')`.
  - `it('another member, even the owner, gets 404 on get, file and delete')` (security).
  - `it('file is EXPORT_NOT_READY until ready, then a 302 with an attachment disposition')` (set the row ready by hand with a stored object).
  - `it('delete cancels a queued export and removes a ready one, parking its object')`.
  - `it('a viewer may estimate and create')`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- exports.spec` → FAIL.
- [ ] **Step 3: Implement** the module per Interfaces; register in the API and worker; `pnpm openapi && pnpm api-client:build`.
- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/api test -- exports.spec` → PASS; `pnpm lint` → 0.
- [ ] **Step 5: Docs** (`backend.md`, `authentication.md`).
- [ ] **Step 6: Commit** `feat(api): request, list and delete ZIP downloads`.

---

### Task 3: Media — JPEG for printing, ZIP names and times

**Files:**
- Create: `apps/api/src/modules/assets/media/print-jpeg.ts`, `apps/api/src/modules/assets/media/print-jpeg.spec.ts`, `apps/api/src/modules/exports/zip-entries.ts`, `apps/api/src/modules/exports/zip-entries.spec.ts`
- Modify: `apps/api/src/modules/assets/index.ts` (export `printJpeg`, `HEIF_DECODER`, `type HeifDecoder`, `ExifToolHost`, `PurgeService`), `apps/api/src/modules/assets/assets.module.ts` (`exports: [HEIF_DECODER, ExifToolHost, PurgeService]`), `apps/api/package.json` + `apps/worker/package.json` (`yazl` runtime, `@types/yazl`, `yauzl` + `@types/yauzl` dev in api)

**Interfaces:**
- Produces:
  - `printJpeg(exif: ExifTool, heif: HeifDecoder, input: { path: string; mime: string }, dir: string): Promise<{ path: string; converted: boolean }>` — returns the input path with `converted: false` for `image/jpeg`, `image/png` and non-images; otherwise writes `<dir>/print.jpg` per Global Constraints and returns it. Throws on a failed conversion (the caller keeps the original).
  - `zip-entries.ts`: `cleanName(name: string): string`, `class EntryNames { take(name: string): string }` (case-insensitive uniqueness with ` (n)`), `jpegName(name: string): string` (replaces the extension with `.jpg`, adds it when none), `entryTime(sortAt: string | null, createdAt: Date): Date` (local wall time of `sortAt`, else `createdAt`; clamped to `1980-01-01T00:00:00` local), `exportFileName(o: { kind: 'selection' | 'album'; title: string | null; createdAt: Date }): string`.

- [ ] **Step 1: Write the failing tests.** `print-jpeg.spec.ts` (real exiftool + `LibheifWasmDecoder`, fixtures `photo.heic`, `raw-portrait.dng`, `no-exif.jpg`, `screenshot.png`, `clip.mp4`):
  - `it('turns HEIC into an upright JPEG that keeps DateTimeOriginal and GPS')` — copy `photo.heic` to a temp dir, write `GPSLatitude=55.75, GPSLatitudeRef=N` into the copy with exiftool first; assert the output is `image/jpeg`, 800×600, `DateTimeOriginal` equals the original's, `GPSLatitude ≈ 55.75`, `Orientation` 1 or absent.
  - `it('gives a RAW its embedded JPEG, upright')` (`raw-portrait.dng`: output height > width, `Orientation` 1 or absent).
  - `it('leaves JPEG, PNG and video alone')` → `converted: false`, same path.
  - `it('throws on a file it cannot decode')` (`corrupt.jpg` with mime `image/heic`).
  - `zip-entries.spec.ts`: `cleanName('../a/b\\c.jpg') === 'a_b_c.jpg'` (separators → `_`, leading dots dropped, control chars removed, empty → `file`); `EntryNames` gives `IMG.HEIC`, `img (2).heic`, `IMG (3).heic`; `jpegName('IMG.HEIC') === 'IMG.jpg'`, `jpegName('scan') === 'scan.jpg'`; `entryTime('1975-05-01T10:00:00', …)` → 1980-01-01 00:00 local; `entryTime(null, created)` → `created`; `exportFileName` for an album titled `Лето/2024` → `Лето_2024.zip`, for a selection created `2026-12-21T23:30:00Z` → `photos-2026-12-21.zip`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- print-jpeg zip-entries` → FAIL.
- [ ] **Step 3: Implement** both files; exiftool copy as `exif.write(out, { Orientation: 1 }, ['-TagsFromFile', original, '-all:all', '-overwrite_original'])` or an equivalent the test proves (orientation must end as 1 after the copy).
- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/api test -- print-jpeg zip-entries` → PASS.
- [ ] **Step 5: Commit** `feat(api): JPEG for printing that keeps the photo's metadata, and ZIP entry names`.

---

### Task 4: The build job

**Files:**
- Create: `apps/api/src/modules/exports/build-export.ts`, `apps/api/src/modules/exports/export-jobs.ts`, `apps/api/src/modules/exports/build-export.spec.ts`
- Modify: `apps/api/src/modules/exports/exports.module.ts` (imports `AssetsModule`, `StorageModule`; providers `BuildExport`, `ExportJobs`)
- Modify: `docs/architecture/backend.md` (the job: lanes, re-check, conversion, ZIP layout)

**Interfaces:**
- Consumes: Task 2 limits/keys/job type; Task 3 `printJpeg`, `EntryNames`, `cleanName`, `jpegName`, `entryTime`.
- Produces: `class BuildExport { run(job: BuildExportJob, attempt: JobAttempt): Promise<void> }`; `class ExportJobs implements OnApplicationBootstrap` (worker only: works `EXPORT_BUILD` and `EXPORT_BUILD_LARGE` with `{ concurrency: 1 }`, `EXPORT_CLEANUP` (Task 5), schedules cleanup).
- Behaviour: in `FamilyDb.run({ familyId, userId })`: row missing or `cancelled` → return; requester not a member (no `member` row) → `failed NOT_A_MEMBER`; set `building`, `done = skipped = kept_original = 0`, `storage_key`. Resolve `asset_ids` through `visibleAssets` joined to `blob` (`storage_key`, `mime`), ordered `sort_at, id`; ids not returned count as `skipped`. Pipe a `yazl.ZipFile` `outputStream` into `storage.putStream(key, …, 'application/zip')`; per asset: `storage.read` (missing → `skipped`), JPEG mode → write to a temp file and `printJpeg` (throw → original, `kept_original++`), `addReadStream`/`addFile` with `{ compress: false, mtime: entryTime(...) }`; every 10 files (and at the end) update `done` and re-read `status` — `cancelled` → stop, destroy the stream so `putStream` aborts, then `storage.delete(key)`. End: `ready`, `size`, `ready_at = now`, `expires_at = now + 7 days`. A throw on the last attempt (`attempt.retryCount >= attempt.retryLimit`) → `failed` with `STORAGE_FAILED` (storage errors) or `PROCESSING_FAILED`, then rethrow-free return; earlier attempts rethrow.

- [ ] **Step 1: Write the failing tests** in `build-export.spec.ts` (seed assets, `storage.put(blob.storageKey, fixtureBytes)`, create the export through `POST /exports`, call `app.get(BuildExport).run(...)`, read the ZIP with `yauzl` from `storage.read`):
  - `it('packs originals byte for byte, in timeline order, with capture times')`.
  - `it('packs JPEG mode: HEIC becomes .jpg, JPEG and video stay')`.
  - `it('a file that fails conversion goes as its original and is counted')` (a blob with mime `image/heic` whose bytes are `corrupt.jpg`).
  - `it('a file made private or trashed after the request is skipped')` (two members; the owner makes one private, another trashed, before the run) → `skipped: 2`, entries exclude them.
  - `it('equal names get (2), and the ZIP is ready with size and expiry')`.
  - `it('a source missing from storage is skipped')`.
  - `it('cancel mid-build leaves no ZIP and status cancelled')` — use a 30-item export and a `BlobStorage` read stub that sets `status = 'cancelled'` after the 12th read; assert `storage.head(key)` is null and `status` stays `cancelled`.
  - `it('a second attempt starts over')` — run once with a storage that throws on the 5th read (not the last attempt → rejects), then run again normally → `done === total`, each entry once.
  - `it('the last failed attempt marks the export failed')`.
  - `it('a requester who left the family gets NOT_A_MEMBER')`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- build-export` → FAIL.
- [ ] **Step 3: Implement** `BuildExport` and `ExportJobs`.
- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/api test -- build-export exports.spec` → PASS.
- [ ] **Step 5: Docs** (`backend.md`).
- [ ] **Step 6: Commit** `feat(api): the worker builds ZIP downloads, originals or JPEG`.

---

### Task 5: Retention and a member leaving

**Files:**
- Create: `apps/api/src/modules/exports/export-cleanup.ts`, `apps/api/src/modules/exports/export-cleanup.spec.ts`
- Modify: `apps/api/src/modules/exports/export-jobs.ts` (work + schedule `EXPORT_CLEANUP`), `apps/api/src/modules/identity/member-files.ts` (`dropMemberExports`), `apps/api/src/modules/identity/members.service.ts` (call it beside `trashPrivateFiles`)
- Modify: `docs/architecture/backend.md` (retention table row; member leaving: exports dropped)

**Interfaces:**
- Produces: `class ExportCleanup { run(now?: Date): Promise<void> }` — family by family as `SYSTEM_ACTOR`: rows `ready` with `expires_at < now`, and `failed`/`cancelled` with `updated_at < now - 7 days` are deleted and their `storage_key`s parked with `orphanKeys`; then `PurgeService.sweep(family)` deletes parked objects. `dropMemberExports(trx: Transaction<DB>, familyId: string, userId: string): Promise<void>` — deletes the member's export rows and inserts their non-null `storage_key`s into `orphan_object` directly (identity does not import exports).

- [ ] **Step 1: Write the failing tests:** `it('deletes expired ZIPs and old failed or cancelled rows, keeps the rest')` (assert rows and `storage.head`), `it('a member removed from the family loses their exports and their ZIPs are parked')` (through the existing remove-member route), `it('a member who leaves loses theirs too')`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- export-cleanup` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/api test -- export-cleanup members` → PASS.
- [ ] **Step 5: Commit** `feat(api): ZIP downloads expire after 7 days and leave with their member`.

---

### Task 6: Web — `DownloadHub`, the downloads feature, dialog and progress

**Files:**
- Create: `libs/web/core/src/download-hub.ts` (+ export from `index.ts`, `download-hub.spec.ts`)
- Create: `libs/web/features/downloads/{package.json,tsconfig.json,README.md,src/index.ts}` (copy the trash feature's setup), `src/data-access/{exports-api.ts,export-queue.ts,export-queue.spec.ts,index.ts}`, `src/feature/{download.dialog.ts,download.dialog.html,download.dialog.spec.ts,download-indicator.ts,download-indicator.spec.ts,index.ts}`, `src/ui/{export-snack.ts,export-snack.html,export-snack.scss,index.ts}`
- Create: `apps/web/src/i18n/downloads/{en,ru}.json`
- Modify: `tsconfig.base.json` (alias), `apps/web/package.json` (`@swarm-keeper/feature-downloads`), `apps/web/src/app/shell/shell.ts`/`shell.html` (mount `<sk-download-indicator />`), `pnpm install`
- Modify: `docs/architecture/frontend.md` (Downloads (A10a): hub, queue, dialog, snack)

**Interfaces:**
- Produces:
  - `DownloadHub` (root): `request(target: { assetIds: string[] } | { albumId: string }): void`; `readonly requests: Observable<DownloadTarget>`; `type DownloadTarget`.
  - `ExportsApi`: `estimate(target)`, `create(target, format)`, `list()`, `get(id)`, `remove(id)` (HttpClient + `firstValueFrom`, types from `@swarm-keeper/api-client`); `fileUrl(id: string): string` → `/api/v1/exports/${id}/file`.
  - `ExportQueue` (root): subscribes to `DownloadHub.requests`, opens `DownloadDialog` (`MatDialog`), on confirm creates the export, then polls `get(id)` every 2000 ms while `queued`/`building`; `readonly current: Signal<Export | null>` (`Export` from `@swarm-keeper/api-client`) (the oldest unfinished export started in this tab, else the last finished one until dismissed); `cancel(id)`; on `ready` calls `download(id)` (`location.assign(fileUrl(id))`, injectable for tests). Drops its state on account or family change (as `UploadQueue`).
  - `DownloadDialog` data `{ target }` → result `'original' | 'jpeg' | undefined`: shows `dialog.counting` then `dialog.summary` from `estimate`; radio Originals (default) / JPEG with hints; errors from the estimate or create shown inline with the `errors.*` copy (`maxSize` via `formatFileSize`), and Download disabled then.
  - `DownloadIndicator` (`sk-download-indicator`): renders nothing in place; an effect opens/updates a persistent `MatSnackBar.openFromComponent(ExportSnack)` from `ExportQueue.current()`: `snack.queued` / `snack.building` + Cancel; `ready` → `snack.ready` + notes + link `snack.open` to `/settings/downloads`, auto-dismiss 8 s; `failed` → `snack.failed` + `snack.open`, 8 s.
- Data hooks: `download-dialog`, `download-format-original`, `download-format-jpeg`, `download-start`, `download-summary`, `download-error`, `export-snack`, `export-snack-cancel`, `export-snack-open`.

- [ ] **Step 1: Write the failing tests:** `download-hub.spec.ts` (`request` emits targets); `export-queue.spec.ts` with `HttpTestingController` and fake timers: `it('asks, creates and polls until ready, then downloads once')`, `it('cancel deletes the export and stops polling')`, `it('a closed dialog creates nothing')`, `it('a failed export stops polling and says so')`, `it('an account change drops the queue')`; `download.dialog.spec.ts`: `it('shows the count and size from the estimate')`, `it('defaults to Originals and returns jpeg when picked')`, `it('says EXPORT_TOO_LARGE with the limits and disables Download')`, ru plurals for 1/3/5; `download-indicator.spec.ts`: `it('shows waiting, then progress, then ready with the notes')`.
- [ ] **Step 2: Run** from `apps/web`: `pnpm exec ng test --watch=false --filter='DownloadHub|ExportQueue|DownloadDialog|DownloadIndicator'` → FAIL.
- [ ] **Step 3: Implement**; i18n files with the exact copy; `pnpm lint` (i18n check) → 0.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Docs** (`frontend.md`).
- [ ] **Step 6: Commit** `feat(web): download dialog and a progress note for ZIP downloads`.

---

### Task 7: Web — Download in the gallery

**Files:**
- Modify: `libs/web/features/gallery/src/ui/selection-bar.{ts,html}` (`canDownload` input, `download` output, an action `{ hook: 'selection-download', icon: 'download', label: 'gallery.selection.download' }` placed first among the actions), `libs/web/features/gallery/src/feature/timeline.page.{ts,html}`, `album.page.{ts,html}` (selection opens to `asset:read`; Download album in the album menu, `data-test="album-download"`), `apps/web/src/i18n/gallery/{en,ru}.json`
- Test: `timeline.page.spec.ts`, `album.page.spec.ts`, `selection-bar` spec if present
- Modify: `docs/architecture/frontend.md` (selection for viewers; Download / Download album)

**Interfaces:**
- Consumes: Task 6 `DownloadHub.request`.
- Behaviour: `canSelect` becomes `asset:read`; the bar's other actions keep their own permission inputs, so a viewer's bar has only Download. Download calls `hub.request({ assetIds: [...selected] })` and clears nothing (the selection stays until the dialog is confirmed or the person clears it). Download album calls `hub.request({ albumId })`.

- [ ] **Step 1: Write the failing tests:** `it('a viewer can select and their bar offers only Download')` (timeline), `it('Download hands the selected ids to the hub')`, `it('the album menu downloads the album')`, `it('a selection in an album downloads those items')`.
- [ ] **Step 2: Run** from `apps/web`: `pnpm exec ng test --watch=false --filter='TimelinePage|AlbumPage|SelectionBar'` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same → PASS; then the full `pnpm --filter @swarm-keeper/web test` → PASS (existing viewer-role tests may assume no selection: update them only where the spec changed the behaviour, and say so in the ledger).
- [ ] **Step 5: Commit** `feat(web): download selected photos or a whole album`.

---

### Task 8: Web — Settings → Downloads

**Files:**
- Create: `libs/web/features/downloads/src/feature/{downloads.page.ts,downloads.page.html,downloads.page.scss,downloads.page.spec.ts,downloads.routes.ts}` (export `DOWNLOADS_ROUTES` from the feature's `index.ts`)
- Modify: `apps/web/src/app/settings/settings-layout.ts` (tabs `['profile','appearance','security','family','downloads']`, comment `t(...)` list), `apps/web/src/app/app.routes.ts` (`settings/downloads` → `loadChildren` `DOWNLOADS_ROUTES`), `apps/web/src/i18n/{en,ru}.json` (`shell.tabs.downloads`), `apps/web/src/app/settings/settings-layout.spec.ts`
- Modify: `docs/architecture/frontend.md`

**Interfaces:**
- Consumes: Task 6 `ExportsApi`, `ExportQueue` (to cancel and to see live progress for exports it polls).
- Produces: the page lists `GET /exports` (`httpResource`), one row per export (`data-test="export-row"`): name, `page.items` with `page.format.*`, size (`FileSizePipe`) when ready, state line (`page.state.*`, the date with `Intl` `dateStyle: 'medium'`), notes (`notes.*`) when non-zero, actions: Download (ready, `export-download`, a link to `fileUrl(id)`), Cancel (queued/building, `export-cancel`), Delete (ready/failed/cancelled, `export-delete`). Rows that are `queued`/`building` are re-read every 2000 ms while the page is open. Empty → `page.empty` (`data-test="downloads-empty"`).

- [ ] **Step 1: Write the failing tests:** `it('lists exports with their state, size and actions')` (one each: queued, building, ready, failed, cancelled), `it('is empty with a hint')`, `it('Delete removes a row; Cancel cancels')`, `it('refreshes building rows until they are ready')`; settings layout `it('shows the Downloads tab')`.
- [ ] **Step 2: Run** from `apps/web`: `pnpm exec ng test --watch=false --filter='DownloadsPage|SettingsLayout'` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same → PASS.
- [ ] **Step 5: UI check** (CLAUDE.md "UI verification") on the e2e stack with a temporary spec (the dev owner has 2FA): at 1440 and 375, en and ru — the timeline selection bar with Download (member and viewer), the album menu, the dialog (counting, summary, JPEG picked, EXPORT_TOO_LARGE), the snack (waiting, building, ready with notes, failed), Settings → Downloads (empty, building, ready, failed, cancelled, a long album name). Fix and re-shoot until clean; delete the temporary spec.
- [ ] **Step 6: Commit** `feat(web): Settings → Downloads lists ZIP downloads`.

---

### Task 9: End to end, docs and verification

**Files:**
- Modify: `apps/web-e2e/tests/albums.spec.ts` or create `apps/web-e2e/tests/downloads.spec.ts`; `apps/web-e2e/package.json` (`yauzl` dev dep if used)
- Modify: `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A10a row + section settled; A10b row: whole archive, "all mine", sidecars, parts, email, the removed member's download), `CLAUDE.md` (the ZIP job in the worker line), the spec if a ruling changed it

- [ ] **Step 1: Write the e2e test** `it('a member downloads two photos as JPEG and finds the ZIP on Downloads')`: upload `photo.heic` and `no-exif.jpg`, select both, Download → JPEG → Download; `page.waitForEvent('download')` (timeout 60 s); read the file with `yauzl`: two entries, both ending in `.jpg`; open Settings → Downloads: one row, ready. And `it('a whole album downloads as originals')`: entries byte-equal in count to the album, names unchanged.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/web-e2e exec playwright test downloads.spec.ts` → PASS in `chromium-en` and `chromium-ru`.
- [ ] **Step 3: Docs** (roadmap, `CLAUDE.md`).
- [ ] **Step 4: Verify** `pnpm lint && pnpm typecheck && pnpm build && pnpm test` → all exit 0; `pnpm openapi && pnpm api-client:build && git diff --exit-code apps/api/openapi.json libs/web/api-client/src/schema.ts` → no diff; `pnpm e2e` → all pass.
- [ ] **Step 5: Commit** `test(e2e): download photos and an album as a ZIP; docs: A10a settled`.
