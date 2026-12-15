# Web Upload and Timeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A family member drops photos or a folder into the web app, watches them upload, and finds them in the timeline grouped by month, in en and ru.

**Architecture:**
- **API:** a stored sort key on `asset` and three read routes: timeline page, month summary, one asset.
- **Contract:** an OpenAPI document generated from the Nest controllers, and TypeScript types generated from it for the web.
- **Upload:** an app-level RxJS upload queue in the upload feature, fed through a small hub in web-core so the gallery can hand it dropped files.
- **Gallery:** a SignalStore per route, plus a pure justified-row layout function.

**Tech Stack:**
- API: NestJS 12, Kysely, PostgreSQL 18, `@nestjs/swagger` 12.1.3.
- Web: Angular 22 (zoneless, signals), `@ngrx/signals` 22, `hash-wasm` 4.13, `openapi-typescript` 7.13.
- Tests: Vitest, Playwright.
- CI: `oasdiff` (Docker image).

**Spec:** `docs/superpowers/specs/2026-12-15-web-upload-timeline-design.md`

## Global Constraints

- **CLAUDE.md invariants hold for every task:**
  - all archive queries go inside `FamilyDb.run`;
  - errors are `{ code, params }`;
  - changes to `/api/v1` are additive only;
  - web: standalone, zoneless, OnPush, signals; RxJS only for the upload queue;
  - no literal text in templates, Transloco scopes per feature with en + ru keys, ICU plurals, dates through `Intl`;
  - tokens only, no fixed widths;
  - feature layers `data-access`/`feature`/`ui`, and features never import each other (Sheriff).
- **Dependency versions are pinned exactly.** Shared ones go in the `catalog:` of `pnpm-workspace.yaml`. Use the newest version that pnpm's release-age guard accepts.
- **Visibility:** an asset is visible when `deleted_at is null` and (`visibility = 'family'` or `owner_id` = the caller).
- **Timeline scope:** the timeline and summary list only `kind in ('photo', 'video')`.
- **Sort:** newest first by `coalesce(taken_at_local, file_modified_at at UTC, created_at at UTC)`, truncated to milliseconds, then `id` descending.
- **Local times on the wire** are text `YYYY-MM-DDTHH:mm:ss.SSS` (always with milliseconds), never shifted by a zone.
- **Timeline paging:** `limit` defaults to 200, max 500.
- **Upload queue:**
  - 2 files at once, 3 parts per file;
  - part retries after 1 s, 4 s, 16 s;
  - status poll every 2 s for at most 10 min;
  - processing tiles poll every 5 s, at most 20 at a time.
- **Previews:** tiles use only `/api/v1/assets/:id/thumb?size=256|512`, never a presigned URL.
- **Duplicates:** a duplicate is a neutral state, never shown in red or as an error.

## Review Focus

1. **Keyset paging at equal sort keys and at sub-second times.** Two assets with the same `sort_at` across a page boundary must appear exactly once each. Pinned in Task 2 (`pages never repeat or skip rows with equal sort keys`).
2. **A dropped folder with HEIC, DNG and `.mts` whose `File.type` is empty.** They must upload with a type from the extension, not be skipped. Pinned in Task 4 (`mimeFor` table test).
3. **A presigned part URL that expired before its PUT (403).** It must get fresh URLs once and continue, not fail the file. Pinned in Task 4 (`refreshes part URLs once on 403`).
4. **Many uploads finishing within seconds.** The timeline must not refetch once per file. Pinned in Task 6 (`refreshes at most once per 2 s`).
5. **A video or failed asset tile whose thumb is 404.** It shows the placeholder with a type icon, never a broken image. Pinned in Task 6 (`shows the type icon when the thumb fails`).

---

### Task 1: Mockups for the timeline and the upload queue

**Files:**
- Create: `docs/design/mockups/gallery/timeline.html`
- Create: `docs/design/mockups/upload/queue.html`

**Interfaces:**
- Consumes: `docs/design/components/bundle.css`, `docs/design/components/PhotoTile/README.md`, `docs/design/components/UploadItem/README.md`, and the existing mockups in `docs/design/mockups/auth` and `settings` (copy their page skeleton).
- Produces: the visual reference for Tasks 5 and 6.

- [ ] **Step 1: Build `timeline.html`.**
  - A shell header with the brand, an "Upload" button, a progress ring "12" and the avatar.
  - The family name as the page title.
  - Two month groups with a heading (`title`) and a count line (`caption`).
  - Justified rows at `tile-size`. Show these tile states:
    - ready;
    - processing ("Processing…");
    - a video with a duration badge;
    - failed with a type icon.
  - An empty-state variant below a divider.
  - Russian copy in a second column is not needed. Use the English copy.
- [ ] **Step 2: Build `queue.html`.**
  - A drop zone with "Choose files" and "Choose folder".
  - The summary "120 of 214 uploaded · 3 duplicates · 2 skipped" with "Retry failed".
  - `UploadItem` rows for Checking, Uploading, Duplicate, Error and Done.
  - A collapsed "Done: 118 files" row.
- [ ] **Step 3: Open both files in a browser and check them.** Tokens only, and nothing overflows at 360 px width.
- [ ] **Step 4: Commit.** `git add docs/design/mockups && git commit -m "docs(design): timeline and upload queue mockups"`

---

### Task 2: Timeline API

**Files:**
- Create: `apps/api/migrations/<ts>_timeline_sort.ts` (`pnpm db:new timeline_sort`)
- Create: `apps/api/src/modules/assets/visibility.ts`
- Create: `apps/api/src/modules/assets/timeline.service.ts`
- Create: `apps/api/src/modules/assets/timeline.controller.ts`
- Create: `apps/api/src/modules/assets/assets.controller.ts`
- Modify: `apps/api/src/modules/assets/previews.service.ts` (use `visibleAssets`)
- Modify: `apps/api/src/modules/assets/assets.module.ts`
- Modify: `apps/api/src/database/schema.ts` (`pnpm db:types`)
- Test: `apps/api/src/modules/assets/timeline.spec.ts`

**Interfaces:**
- Consumes:
  - `startArchiveApp`, `uploadClient`, `putParts`, `fixture` from `assets/testing.ts`;
  - `createFamily`, `createMember`, `sessionFor`, `ownerDatabase` from `identity/testing.ts`.
- Produces:
  - **Column:** `asset.sort_at` (timestamp, stored generated).
  - **Types**, exported from `timeline.service.ts`:
    ```ts
    export interface TimelineItem {
      id: string; kind: 'photo' | 'video'; status: 'processing' | 'ready' | 'failed';
      width: number | null; height: number | null; durationMs: number | null;
      takenAt: { local: string; offset: number | null } | null;
      sortAt: string; originalName: string;
    }
    export interface TimelinePage { items: TimelineItem[]; nextCursor: string | null }
    export interface TimelineMonth { month: string; photos: number; videos: number }
    export interface TimelineSummary { months: TimelineMonth[] }
    ```
  - **Service:** `TimelineService.page(ctx, { cursor?: string; limit?: string })`, `.summary(ctx)` and `.get(ctx, id)`.
  - **Routes:**
    - `GET /api/v1/timeline?cursor&limit` returns `TimelinePage`;
    - `GET /api/v1/timeline/summary` returns `TimelineSummary`;
    - `GET /api/v1/assets/:id` returns `TimelineItem`.

    All three are under `@RequirePermission('asset', 'read')`.
  - **Visibility helper:** `visibleAssets(trx, ctx)` in `visibility.ts`, a Kysely `selectFrom('asset')` with the visibility filter, reused by previews.

- [ ] **Step 1: Write the failing tests in `timeline.spec.ts`.**

  Arrange: a fresh family per test. Create assets through the owner database, inserting `blob` and `asset` rows directly (no S3), with chosen `taken_at_local`, `file_modified_at`, `created_at`, `kind`, `status` and `visibility`. Then call the routes with a session.

  ```ts
  it('lists newest first by capture time, then file date, then upload time')
  // A taken 2024-03-01T10:00:00, B no taken + file_modified_at 2024-05-01T00:00:00Z, C neither, created 2025-01-01T00:00:00Z
  // → order C, B, A; B.sortAt === '2024-05-01T00:00:00.000'; A.takenAt === { local: '2024-03-01T10:00:00.000', offset: null }
  it('pages never repeat or skip rows with equal sort keys')
  // 5 assets with identical taken_at_local; limit=2 → 3 pages, ids all distinct, union = 5, last nextCursor null
  it('orders sub-second times correctly across pages')
  // taken .123 and .124 and .125 with limit=1 → .125, .124, .123
  it('leaves out deleted assets, documents, other families and other members\' private assets')
  it('shows the caller their own private assets')
  it('rejects a bad limit and a bad cursor')
  // limit=0, 501, 'x' → 400 { code: 'INVALID_REQUEST', params: { field: 'limit' } }; cursor='!!' → field 'cursor'
  it('summarises photos and videos per month, newest first')
  // two photos + one video in 2024-03, one photo in 2023-12 → [{month:'2024-03',photos:2,videos:1},{month:'2023-12',photos:1,videos:0}]
  it('returns one visible asset and 404 NOT_FOUND for an invisible, deleted or malformed id')
  it('pages through the index without sorting the family')
  // EXPLAIN (format json) of the page query for 2000 rows in one family has no "Sort" node
  ```

  Also extend the timeline test with a real upload: `uploadClient` + `putParts` + verify (the pattern from `verify-upload.spec.ts`). The new asset appears with `status: 'processing'`, and `width`/`height` are null until processed.
- [ ] **Step 2: Run.** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/timeline.spec.ts`. Expected: FAIL (404 on `/api/v1/timeline`).
- [ ] **Step 3: Migration.**
  - Add the column: `sort_at timestamp generated always as (date_trunc('milliseconds', coalesce(taken_at_local, file_modified_at at time zone 'UTC', created_at at time zone 'UTC'))) stored`.
  - Add the index: `asset_family_timeline_idx` on `(family_id, sort_at desc, id desc)`.
  - `down` drops both.
  - Run `pnpm db:migrate && pnpm db:types` and commit `schema.ts`.
  - If PostgreSQL refuses the expression as not immutable, use a trigger-maintained plain column instead, and ledger it as a ruling.
- [ ] **Step 4: Implement `visibility.ts`, the service and the two controllers.**
  - **Paging:**
    - the cursor is base64url of `JSON.stringify([sortAtText, id])`;
    - the page condition is `(sort_at, id) < (cursor.sortAt::timestamp, cursor.id::uuid)` as a row comparison;
    - fetch `limit + 1` rows to know whether `nextCursor` exists.
  - **Formatting:** `to_char(x, 'YYYY-MM-DD"T"HH24:MI:SS.MS')` for `sortAt` and `takenAt.local`.
  - **Dimensions:** join `blob` for `width`, `height` and `durationMs`.
  - **Summary:** group by `to_char(sort_at, 'YYYY-MM')`, with `count(*) filter (where kind = 'photo')` and the same for videos.
  - **Validation:**
    - `limit` must be an integer string from 1 to 500;
    - the cursor must decode to a valid timestamp text and a UUID (`isUuid`);
    - anything else is `INVALID_REQUEST`.
  - **Single asset:** `get` reuses the item select and adds `where id`. Not a UUID, or not found, is `NotFoundException({ code: 'NOT_FOUND', params: {} })`.
  - **Previews:** switch `PreviewsService` to `visibleAssets`. `previews.spec.ts` stays green.
- [ ] **Step 5: Run.** The timeline and previews specs. Expected: PASS.
- [ ] **Step 6: Commit.** `feat(api): timeline, month summary and single-asset routes`

---

### Task 3: OpenAPI document and generated web types

**Files:**
- Create: `apps/api/src/openapi/openapi.ts` (`buildOpenApi(app: INestApplication): OpenAPIObject`)
- Create: `apps/api/src/openapi/schemas.ts` (documentation-only classes with `@ApiSchema`/`@ApiProperty`)
- Create: `apps/api/src/openapi-cli.ts` (writes `apps/api/openapi.json`)
- Create: `apps/api/openapi.json` (generated, committed)
- Create: `apps/api/src/openapi/openapi.spec.ts`
- Modify: every controller (`health`, `me`, `sessions`, `invitations`, `uploads`, `previews`, `timeline`, `assets`) with `@ApiTags`, `@ApiOperation({ operationId })`, `@ApiBody`, `@ApiResponse`
- Modify: `apps/api/package.json` (dep `@nestjs/swagger`; script `"openapi": "pnpm build && node dist/apps/api/src/openapi-cli.js"`), and `apps/worker/package.json` (the dep, because the worker compiles API sources)
- Modify: root `package.json` (scripts `"openapi"` and `"api-client:build"`)
- Create: `libs/web/api-client/src/schema.ts` (generated)
- Modify: `libs/web/api-client/src/index.ts`, `libs/web/api-client/package.json` (devDep `openapi-typescript`)
- Modify: `.github/workflows/ci.yml` (`check` job: freshness and `oasdiff`)
- Modify: `CLAUDE.md` (Commands: `pnpm openapi`, `pnpm api-client:build`, and how CI checks them)

**Interfaces:**
- Consumes: the controllers and the result types from Task 2 and A1/A2 (`InitResult`, `StatusResult`, `PartUrl`).
- Produces:
  - **Component schema names:** `ApiError {code, params}`, `TimelineItem`, `TimelinePage`, `TimelineMonth`, `TimelineSummary`, `UploadInitRequest`, `UploadInitExists`, `UploadInitStarted`, `PartUrl`, `UploadPartsRequest`, `UploadCompleteRequest`, `UploadStatus`. The builder names the schemas for me, sessions and invitations.
  - **Operation ids:** `initUpload`, `getUploadParts`, `completeUpload`, `getUpload`, `getTimeline`, `getTimelineSummary`, `getAsset`, `getAssetThumb`, `getAssetPreview` (plus the builder's for the rest).
  - **Exports** from `@swarm-keeper/api-client`: `paths`, `components`, and the type aliases `TimelineItem`, `TimelinePage`, `TimelineSummary`, `TimelineMonth`, `UploadInitRequest`, `UploadInitResult` (= `UploadInitExists | UploadInitStarted`), `UploadStatus`, `PartUrl`, `ApiError`.

- [ ] **Step 1: Write the failing test `openapi.spec.ts`.**

  ```ts
  it('documents every /api/v1 controller route')
  // collect routes from Nest's metadata (DiscoveryService or the Express router stack) under API_PREFIX,
  // excluding /api/auth/*; every (method, path) appears in buildOpenApi(app).paths with an operationId
  it('documents errors as ApiError')
  // components.schemas.ApiError has required ['code','params']; /timeline get has a 400 response referencing it
  it('is what is committed')
  // JSON.stringify(sorted(buildOpenApi(app))) === readFileSync('apps/api/openapi.json') (trimmed)
  ```
- [ ] **Step 2: Run.** Expected: FAIL (module not found).
- [ ] **Step 3: Implement.**
  - **Building the document:** `buildOpenApi` uses `SwaggerModule.createDocument` with `DocumentBuilder`:
    - title `Swarm Keeper API`, version `1`;
    - a cookie auth scheme `better-auth.session_token` and bearer;
    - recursively sorted keys, for a stable diff.
  - **The CLI:** `openapi-cli.ts` creates the app the way `main.ts` does (`configureApp`), without `listen`, and writes the file with a trailing newline.
    - Prefer `NestFactory.create(AppModule, { preview: true, bodyParser: false })`.
    - If preview mode does not give routes, use a real create with the dev env defaults, and ledger a ruling.
  - **Request bodies:** bodies stay `unknown` in the handlers. Describe them with `@ApiBody({ type: UploadInitRequestDoc })`; no validation changes.
- [ ] **Step 4: Generate the files.** Run `pnpm openapi`, then `pnpm api-client:build`.
  - `api-client:build` = `openapi-typescript apps/api/openapi.json -o libs/web/api-client/src/schema.ts && prettier --write libs/web/api-client/src/schema.ts`.
  - Then add the aliases to `index.ts`.
- [ ] **Step 5: Run.** The spec and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 6: CI.** In the `check` job, after build:
  - Freshness:
    - `pnpm --filter @swarm-keeper/api exec node dist/apps/api/src/openapi-cli.js && pnpm api-client:build`;
    - `git diff --exit-code apps/api/openapi.json libs/web/api-client/src/schema.ts`.
  - Breaking changes, on `pull_request` only:
    - `git fetch origin ${{ github.base_ref }} --depth=1`;
    - `git show FETCH_HEAD:apps/api/openapi.json > /tmp/base.json`. If that fails, skip with a notice (the first PR has no base file).
    - `docker run --rm -v "$PWD:/w" -v /tmp:/t tufin/oasdiff:<pinned tag> breaking /t/base.json /w/apps/api/openapi.json --fail-on ERR`.
- [ ] **Step 7: Commit.** `feat(api): OpenAPI document and generated web API types`

---

### Task 4: Upload queue (data-access) and the upload hub in web-core

**Files:**
- Create: `libs/web/core/src/upload-hub.ts`, `libs/web/core/src/files-from-drop.ts`; export both from `libs/web/core/src/index.ts`
- Create in `libs/web/features/upload/src/data-access/`:
  - `mime.ts`
  - `upload-api.ts`
  - `hasher.ts`
  - `sha256.worker.ts`
  - `upload-errors.ts`
  - `upload-queue.ts`
  - `index.ts`
- Modify: `libs/web/features/upload/package.json` (deps `hash-wasm`, `@swarm-keeper/api-client`, `@swarm-keeper/web-core`)
- Test: `mime.spec.ts`, `upload-queue.spec.ts`, and `libs/web/core/src/upload-hub.spec.ts`

**Interfaces:**
- Consumes: the `@swarm-keeper/api-client` types `UploadInitRequest`, `UploadInitResult`, `UploadStatus`, `PartUrl`.
- Produces:
  - **web-core:**
    ```ts
    @Injectable({ providedIn: 'root' }) export class UploadHub {
      readonly requests: Observable<readonly File[]>;   // files handed to the queue
      enqueue(files: readonly File[]): void;
      readonly changed: Signal<number>;                  // bumps when an upload reaches done or duplicate
      notifyChanged(): void;
    }
    export function filesFromDrop(data: DataTransfer): Promise<File[]>; // walks folders via webkitGetAsEntry
    ```
  - **upload data-access:**
    ```ts
    export function mimeFor(file: { name: string; type: string }): string | null;
    export const UPLOAD_API: InjectionToken<UploadApi>;  // default HttpUploadApi
    export interface UploadApi {
      init(body: UploadInitRequest): Promise<UploadInitResult>;
      parts(uploadId: string, partNumbers: number[]): Promise<PartUrl[]>;
      complete(uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<UploadStatus>;
      status(uploadId: string): Promise<UploadStatus>;
      putPart(url: string, body: Blob, onProgress: (sent: number) => void): Promise<string>; // ETag
    }
    export const HASHER: InjectionToken<Hasher>;         // default WorkerHasher
    export interface Hasher { hash(file: File, onProgress: (read: number) => void): Promise<string> }
    export type UploadStep = 'waiting' | 'hashing' | 'uploading' | 'verifying' | 'duplicate' | 'done' | 'failed';
    export type UploadErrorKey = 'network' | 'unsupported' | 'tooLarge' | 'damaged' | 'unknown';
    export interface UploadItemState {
      id: string; name: string; size: number; step: UploadStep;
      progress: number;            // 0..1 within the current step
      error: UploadErrorKey | null;
      stillProcessing: boolean;    // done, but the 10 min status poll ran out
    }
    export interface UploadSummary { total: number; done: number; duplicates: number; failed: number; skipped: number; active: number }
    @Injectable({ providedIn: 'root' }) export class UploadQueue {
      readonly items: Signal<readonly UploadItemState[]>;
      readonly summary: Signal<UploadSummary>;
      readonly progress: Signal<number | null>; // bytes-weighted 0..1 while active, else null
      add(files: readonly File[]): void;
      retry(id: string): void;
      retryFailed(): void;
    }
    ```
  - **Queue wiring:**
    - `UploadQueue` subscribes to `UploadHub.requests` in its constructor.
    - It calls `UploadHub.notifyChanged()` on done and duplicate.
    - While `summary().active > 0`, it holds a `beforeunload` listener.

- [ ] **Step 1: Write the failing tests.**

  `mime.spec.ts`:
  ```ts
  it.each([
    [{ name: 'a.jpg', type: 'image/jpeg' }, 'image/jpeg'],
    [{ name: 'IMG_1.HEIC', type: '' }, 'image/heic'],
    [{ name: 'b.heif', type: 'application/octet-stream' }, 'image/heif'],
    [{ name: 'c.dng', type: '' }, 'image/x-adobe-dng'],
    [{ name: 'd.CR3', type: '' }, 'image/x-cr3'],
    [{ name: 'e.nef', type: '' }, 'image/x-nef'],
    [{ name: 'f.mts', type: '' }, 'video/mp2t'],
    [{ name: 'g.m2ts', type: '' }, 'video/mp2t'],
    [{ name: 'h.mkv', type: '' }, 'video/x-matroska'],
    [{ name: 'i.3gp', type: '' }, 'video/3gpp'],
    [{ name: 'notes.txt', type: 'text/plain' }, null],
    [{ name: 'noext', type: '' }, null],
  ])('mimeFor(%o) → %s')
  ```
  Also cover `cr2`, `arw`, `raf`, `orf` and `rw2` → `image/x-<ext>`.

  `upload-queue.spec.ts` (TestBed with fake `UPLOAD_API` and `HASHER`, fake timers):
  ```ts
  it('marks a file the server already has as duplicate and notifies the hub')
  it('uploads parts, completes with their ETags and ends done after the status poll')
  it('runs at most 2 files and 3 parts per file at once')
  it('retries a failed part after 1 s, 4 s and 16 s, then fails the file as network')
  it('refreshes part URLs once on 403 and continues')
  it('maps 415 to unsupported, 413 to tooLarge, HASH_MISMATCH/UPLOAD_INCOMPLETE to damaged')
  it('counts files with no photo or video type as skipped without calling the API')
  it('ends done with stillProcessing after 10 minutes of verifying')
  it('retry restarts a failed file and skips hashing when the hash is known')
  it('reports bytes-weighted progress while active and null when idle')
  it('takes files from UploadHub.enqueue')
  ```
  `upload-hub.spec.ts`: `enqueue` reaches `requests` subscribers, and `notifyChanged` bumps `changed`.
- [ ] **Step 2: Run.** `pnpm --filter @swarm-keeper/web test`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement.**
  - **`HttpUploadApi`** uses `HttpClient`:
    - `/api/v1/uploads` routes.
    - `putPart` is `PUT` to the presigned URL with `reportProgress`, `observe: 'events'`, and the `ETag` header from the response.
  - **`WorkerHasher`:**
    - `new Worker(new URL('./sha256.worker', import.meta.url), { type: 'module' })`;
    - one worker, files hashed one at a time;
    - the worker reads `file.slice()` in 8 MiB chunks into `hash-wasm`'s `createSHA256()`;
    - it posts `{ read }` progress and `{ hex }` at the end.

    If the Angular builder needs worker tsconfig wiring (`tsconfig.worker.json`, `webWorkerTsConfig`), add it to `apps/web`.
  - **Init body:** `{ size, mime: mimeFor(file), sha256, originalName: file.name, fileModifiedAt: new Date(file.lastModified).toISOString() }`.
  - **Error mapping:**
    - `HttpErrorResponse.status === 0` → `network`;
    - 415 → `unsupported`;
    - 413 → `tooLarge`;
    - upload status `failed` with `errorCode` `HASH_MISMATCH` or `UPLOAD_INCOMPLETE` → `damaged`;
    - anything else → `unknown`.
- [ ] **Step 4: Run.** Expected: PASS. `pnpm lint` (Sheriff) is clean.
- [ ] **Step 5: Commit.** `feat(web): upload queue with hashing in a worker`

---

### Task 5: Upload UI: `/upload`, header button and progress

**Files:**
- Create in `libs/web/features/upload/src/ui/`:
  - `upload-item.ts` (`sk-upload-item`, one `UploadItemState` row per the `UploadItem` README, without Pause);
  - `index.ts`.
- Create in `libs/web/features/upload/src/feature/`:
  - `upload.page.ts`, `.html`, `.scss`;
  - `upload-button.ts`: a header button with a hidden `<input type=file multiple accept="image/*,video/*">`, which feeds `UploadQueue.add`;
  - `upload-indicator.ts`: a progress ring with the active count, a link to `/upload`, hidden when idle;
  - `upload.routes.ts` (`UPLOAD_ROUTES`);
  - `index.ts`.
- Modify: `libs/web/features/upload/src/index.ts` (export `UPLOAD_ROUTES`, `UploadButton`, `UploadIndicator`)
- Modify: `apps/web/src/app/app.routes.ts`, and `apps/web/src/app/shell/shell.html`/`.ts`
- Create: `apps/web/src/i18n/upload/en.json`, `ru.json`
- Modify: root `apps/web/src/i18n/en.json`/`ru.json` (`shell.upload`, `shell.uploading`)
- Modify: `libs/web/ui/icons.json` (`folder`, `image`, `movie`, `refresh`), then `pnpm icons:build`
- Test: `upload.page.spec.ts`, `upload-item.spec.ts`, `upload-indicator.spec.ts`

**Interfaces:**
- Consumes: `UploadQueue`, `UploadItemState`, `UploadSummary` (Task 4); `permissionGuard` and `familyGuard`; `CanDirective`; `FileSizePipe`.
- Produces:
  - **Route:** `UPLOAD_ROUTES`, with path `upload` and `canMatch: [familyGuard, permissionGuard('asset', 'create')]`, the `upload` Transloco scope, and `UploadPage`.
  - **Header components** for the shell: `UploadButton` (`sk-upload-button`) and `UploadIndicator` (`sk-upload-indicator`).
  - **`data-test` hooks:**
    - `upload-button`, `upload-input`, `upload-indicator`;
    - `drop-zone`, `choose-files`, `choose-folder`;
    - `upload-summary`, `retry-failed`;
    - `upload-item` (with `data-step`), `done-collapsed`.

- [ ] **Step 1: Write the failing tests.**
  ```ts
  // upload-item.spec.ts
  it('shows each step with a word, not only a colour')        // hashing → 'Checking', duplicate → 'Duplicate', failed → 'Retry'
  it('describes errors in plain words without codes')        // error 'network' → 'No connection to the server'
  it('shows the duplicate state without error styling')
  // upload.page.spec.ts (fake UploadQueue signals)
  it('summarises uploaded, duplicate and skipped counts with plurals in en and ru')
  it('collapses finished rows into one')
  it('retries failed files')
  it('adds chosen files and folders to the queue')
  // upload-indicator.spec.ts
  it('is hidden when idle and links to /upload with the active count while uploading')
  ```

  Template-literal checks go through the existing `literalText` helper, as other pages do.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement the components, routes, shell wiring and i18n.**
  - In the shell header, put `<sk-upload-indicator>` and `<sk-upload-button *skCan="['asset','create']">` before the avatar.
  - The `/upload` drop zone uses `filesFromDrop`, and the folder input uses `webkitdirectory`.
  - **en copy:**
    - Checking, Uploading, Processing, Duplicate, Done, Retry, Retry failed, Choose files, Choose folder;
    - "Drop photos and videos here";
    - "already in the archive";
    - "{count, plural, one {# file skipped} other {# files skipped}}: not photos or videos";
    - error lines: "No connection to the server", "This file type isn't supported", "The file is too large", "The upload was damaged, try again", "Something went wrong, try again";
    - "Leaving this page stops the uploads" is the `beforeunload` text, which browsers may ignore.
  - **ru copy:** a natural translation with ICU plurals `one/few/many/other`.
- [ ] **Step 4: Run.** Web tests, `pnpm lint` (including `i18n:check`). Expected: PASS.
- [ ] **Step 5: Commit.** `feat(web): upload page, header upload button and progress`

---

### Task 6: Gallery: timeline at `/`

**Files:**
- Create `libs/web/features/gallery/src/data-access/`:
  - `timeline-api.ts` (`TimelineApi`: `page(cursor?)`, `summary()`, `asset(id)` via `HttpClient`);
  - `timeline.store.ts` (`TimelineStore`, `@ngrx/signals` `signalStore`);
  - `index.ts`.
- Create `libs/web/features/gallery/src/ui/`:
  - `justify.ts` (pure layout);
  - `photo-tile.ts` (`sk-photo-tile`);
  - `month-heading.ts`;
  - `index.ts`.
- Create `libs/web/features/gallery/src/feature/`:
  - `timeline.page.ts`, `.html`, `.scss`;
  - `gallery.routes.ts` (`GALLERY_ROUTES`);
  - `index.ts`.
- Modify: `libs/web/features/gallery/src/index.ts` and `package.json` (deps `@ngrx/signals`, `@swarm-keeper/api-client`, `@swarm-keeper/web-core`)
- Modify: `apps/web/src/app/app.routes.ts` (`GALLERY_ROUTES` replaces `HOME_ROUTES`)
- Delete: `libs/web/features/auth/src/feature/home-placeholder.page.*`, `HOME_ROUTES` and its export, and the `auth.home.*` keys
- Create: `apps/web/src/i18n/gallery/en.json` and `ru.json`
- Test: `justify.spec.ts`, `timeline.store.spec.ts`, `photo-tile.spec.ts`, `timeline.page.spec.ts`

**Interfaces:**
- Consumes:
  - `TimelineItem`, `TimelinePage`, `TimelineSummary` from `@swarm-keeper/api-client`;
  - `UploadHub` and `filesFromDrop` from web-core;
  - `AuthService.activeFamily`, `AppearanceService.lang` and `AppearanceService.uiSize`.
- Produces:
  - **Layout:**
    ```ts
    export interface JustifiedTile { index: number; width: number }
    export interface JustifiedRow { height: number; tiles: JustifiedTile[] }
    export function justify(items: readonly { width: number | null; height: number | null }[],
                            containerWidth: number, rowHeight: number, gap: number): JustifiedRow[];
    ```
  - **Store:** `TimelineStore` with:
    - state `{ items: TimelineItem[]; nextCursor: string | null; months: TimelineMonth[]; loading: boolean; error: boolean; done: boolean }`;
    - computed `groups: { month: string; items: TimelineItem[] }[]` and `processingIds: string[]` (the first 20 processing items in order);
    - methods `load()`, `loadMore()`, `refresh()` and `pollProcessing()`.
  - **Route:** `GALLERY_ROUTES` with path `''`, `pathMatch: 'full'`, the `gallery` scope, and `TimelineStore` in `providers`.
  - **`data-test` hooks:** `family` (the page title with the active family's name, which the existing e2e scenarios read), `month`, `photo-tile` (with `data-status`), `timeline-empty`, `load-more`.

- [ ] **Step 1: Write the failing tests.**
  ```ts
  // justify.spec.ts
  it('fills a row exactly once it reaches the container width')
  // four 3:2 items (300x200), width 600, rowHeight 120, gap 0 → one row, height 100, widths 150 each
  it('keeps the last row at rowHeight')
  // five 3:2 items → rows[1] = { height: 120, tiles: [{ index: 4, width: 180 }] }
  it('accounts for gaps')
  // two 1:1 items, width 250, rowHeight 120, gap 10 → height 120, widths 120
  it('treats missing dimensions as square and caps aspect ratio at 4')
  // { width: null, height: null } → ratio 1; 2000x100 → ratio 4
  // timeline.store.spec.ts (fake TimelineApi, fake timers)
  it('loads the summary and first page, then appends the next page with the cursor')
  it('groups items by the year-month of sortAt')
  it('polls at most 20 processing items every 5 s and replaces them when ready')
  it('refreshes at most once per 2 s when UploadHub.changed bumps repeatedly')
  // photo-tile.spec.ts
  it('uses the stable thumb URL with a 256/512 srcset, lazy loading and an alt with name and date')
  it('shows Processing… while processing')
  it('shows a duration badge on videos')
  it('shows the type icon when the thumb fails')
  // timeline.page.spec.ts
  it('shows the family name, month headings with counts from the summary in the active locale')
  it('shows the empty state with an upload button for members only')
  it('hands dropped files to UploadHub and offers a link to /upload')
  ```
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Layout:** aspect ratio = `min(width / height, 4)`. A row closes when `sum(ratio) * rowHeight + gap * (n - 1) >= containerWidth`, and its height is `(containerWidth - gap * (n - 1)) / sum(ratio)`.
  - **Measuring:** the page reads its width with a `ResizeObserver`, and the row height from the computed `--tile-size` (or `--tile-size-large` when `uiSize() === 'large'`).
  - **Scroll paging:** an `IntersectionObserver` on a sentinel calls `loadMore()`.
  - **Polling:** an `effect` on `UploadHub.changed` calls a throttled `refresh()`. `pollProcessing` runs on a 5 s interval while `processingIds` is not empty.
  - **Month heading:**
    - The month name uses `Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric' })`.
    - The counts use the ICU key `gallery.month.count`: `{photos, plural, …}` plus videos when non-zero.
  - **Video duration:** `m:ss`, or `h:mm:ss` from an hour up.
  - **Dropping files:**
    - On drop, `filesFromDrop` → `UploadHub.enqueue`.
    - Then a `MatSnackBar` "Uploading N files" with the action "Show", which navigates to `/upload`.
    - Only for users who can create assets; others get no drop handling.
  - **No family:** with no active family, the page shows the existing "no family" message, moved to `gallery.noFamily`.
- [ ] **Step 4: Run.** Web tests and lint. Expected: PASS. Update the auth spec or e2e text helpers that referenced `auth.home`.
- [ ] **Step 5: Commit.** `feat(web): timeline grouped by month with justified rows`

---

### Task 7: End to end: upload and see it in the timeline

**Files:**
- Modify: `apps/web-e2e/prepare-api.sh` (start the worker in the background against the e2e database, and kill it on exit)
- Modify: `.github/workflows/ci.yml` (`e2e` job: `docker compose up -d --wait garage`, `sh infra/dev/garage-init.sh`, `pnpm s3:cors`, as in `check`)
- Create: `apps/web-e2e/tests/upload-timeline.spec.ts`
- Modify: `apps/web-e2e/support/fixtures.ts` (`text()` scope union gains `'upload' | 'gallery'`)

**Interfaces:**
- Consumes: the hooks from Tasks 5 and 6; the fixture `apps/api/test/fixtures/exif-orient6.jpg`; `signInPage`, `OWNER` and `ownerSecret`.
- Produces: none.

- [ ] **Step 1: Write the scenario.**
  ```ts
  test('a member uploads a photo and finds it in the timeline', async ({ page, lang }, info) => {
    // copy exif-orient6.jpg with `${info.project.name}-${Date.now()}` appended after the JPEG end marker
    // (bytes after FFD9 are ignored by decoders) → a fresh sha256, same EXIF date
    // signInPage(owner); goto('/upload'); setInputFiles on hook('upload-input') or the page's file input
    // expect upload-item[data-step="done"] (timeout 60 s)
    // goto('/'); expect a photo-tile[data-status="ready"] whose img has naturalWidth > 0 (poll, 60 s)
    // expect the month heading for the fixture's EXIF month in `lang`, formatted with Intl in the test
  });
  ```
  Read the fixture's capture date once from `apps/api/test/fixtures/README.md` or with exiftool when writing the test, and hard-code the month.
- [ ] **Step 2: Run.** `pnpm e2e`. Expected: FAIL until the worker is started.
- [ ] **Step 3: Start the worker in `prepare-api.sh`.**
  - Start `node apps/worker/dist/apps/worker/src/main.js &` with the same `DATABASE_URL`.
  - Add a `trap 'kill $WORKER' EXIT INT TERM`.
  - Keep `exec`-ing the API, or replace `exec` with `wait`, so the trap fires.
  - Make sure `pnpm e2e` builds the worker. Check how the API dist is built for e2e today, and add the worker beside it.
- [ ] **Step 4: Run.** `pnpm e2e`. Expected: all scenarios pass in `chromium-en` and `chromium-ru`.
- [ ] **Step 5: Commit.** `test(e2e): upload a photo and see it in the timeline`

---

### Task 8: Docs and full verification

**Files:**
- Modify: `docs/architecture/backend.md`:
  - section 9 gets the timeline and assets routes and the OpenAPI document;
  - section 5 gets `asset.sort_at`.
- Modify: `docs/architecture/frontend.md`:
  - Uploading: no resume yet, type by extension;
  - Gallery: no virtual scrolling yet, the processing poll.
- Modify: `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A3 settled: the layout is justified rows; deferred resume, virtual scroll, scrubber, pause)
- Modify: `CLAUDE.md`, if Task 3 or Task 7 changed commands or the e2e prerequisites (worker started by e2e)

- [ ] **Step 1: Update the docs.**
- [ ] **Step 2: Run** `pnpm lint && pnpm typecheck && pnpm build && pnpm test && pnpm e2e`. Expected: all exit 0.
- [ ] **Step 3: Manual smoke.**
  - Run the API, the worker and the web dev server.
  - Drop a folder holding JPEG, HEIC and an MP4 onto `/`.
  - The queue shows on `/upload`. Tiles appear as Processing and turn into previews. The video shows the duration badge.
  - Before starting, run `ps` to make sure no stale worker from an earlier session is running.
- [ ] **Step 4: Commit.** `docs: web upload and timeline in the architecture docs and roadmap`
