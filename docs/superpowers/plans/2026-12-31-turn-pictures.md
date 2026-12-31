# Turning Pictures (A8c) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn a photo or an image document by 90° steps, for everyone and everywhere it is shown, while the uploaded file stays as it is and can be downloaded.

**Architecture:** An asset's `blob_id` stays the file the archive shows. Turning makes a corrected copy, a blob of its own, in a worker job, and swaps it in; `original_blob_id` then names the uploaded file. Everything that reads through `blob_id` follows by itself; the few places that mean the uploaded file go through one helper.

**Tech Stack:** NestJS, Kysely, PostgreSQL 18, pg-boss, sharp 0.35, exiftool-vendored, Angular 22 (signals, NgRx SignalStore), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-31-turn-pictures-design.md`

## Global Constraints

- Branch `feat/turn-pictures`. English in code, comments, docs and commits. Conventional Commits with the session's attribution lines.
- `turn` is `0 | 90 | 180 | 270`, clockwise from the uploaded file as it was shown (upright by its EXIF). Stored edits are `{ "turn": 90 | 180 | 270 }`; 0 is stored as null.
- A copy is always made from the uploaded file, never from another copy. PNG stays PNG; everything else becomes JPEG.
- A copy's XMP `InstanceID` is its blob's id.
- Rights: `mayDescribe`. Errors are codes: `INVALID_REQUEST`, `FORBIDDEN`, `NOT_FOUND`, `EDIT_NOT_SUPPORTED` (409). The stored failure is `EDIT_FAILED`.
- Never say in an answer, a log or an audit event that another record has the same bytes. Never give out a blob's id.
- API changes are additive. After a route or schema change: `pnpm openapi && pnpm api-client:build`, both files committed. After a migration: `pnpm db:types`, `schema.ts` committed.
- Web: no literal text in templates, en and ru keys together, tokens only, standalone + OnPush + signals, features never import each other.
- API tests need `pnpm infra:up`. Run one file with `pnpm --filter @swarm-keeper/api exec vitest run <path>`; web files with the package's own filter.

## Review Focus

1. **A newer turn while a copy is being made**: the last wanted turn wins and no object is left behind (Task 4).
2. **A photo turned while it is in several places** (album cover, map, a face's photo): no place shows the old picture from the browser's cache (Task 7).
3. **A HEIC or RAW whose copy is a JPEG**: downloads carry a `.jpg` name and open; zoom works in a browser that cannot show HEIC (Tasks 6, 10).
4. **Leaving the page within 600 ms of the press, or coming back while the copy is being made**: the turn is saved, and the picture is shown turned and waiting, not crooked (Task 9).
5. **The same crooked file uploaded again after it was turned, or restored from the trash beside it**: no second record and no 500 from the unique index (Task 3).

---

### Task 1: Columns and the two small helpers

**Files:**
- Create: migration via `pnpm db:new asset_edits`; `apps/api/src/modules/assets/picture-edits.ts`
- Modify: `apps/api/src/database/schema.ts` (generated)
- Test: `apps/api/src/modules/assets/picture-edits.spec.ts`

**Interfaces:**
- Produces:
```ts
export type Turn = 0 | 90 | 180 | 270;
export interface PictureEdits { turn: 90 | 180 | 270 }
export function parseTurn(body: unknown): Turn;              // 400 INVALID_REQUEST { field: 'turn' }
export function turnOf(edits: unknown): Turn;                // null -> 0
export function editsOf(turn: Turn): PictureEdits | null;    // 0 -> null
export function between(from: Turn, to: Turn): Turn;         // (to - from) mod 360
export function turnBox(box: Box, by: Turn): Box;            // fractions of the picture; Box from face-place.ts
export const uploadedBlob: RawBuilder<string>;               // coalesce(asset.original_blob_id, asset.blob_id)
```

- [ ] **Step 1: Write the failing tests**

```ts
it.each([
  [90, { x: 0.6, y: 0.1, w: 0.2, h: 0.3 }],
  [180, { x: 0.6, y: 0.6, w: 0.3, h: 0.2 }],
  [270, { x: 0.2, y: 0.6, w: 0.2, h: 0.3 }],
] as const)('turns a box by %i', (by, expected) => {
  const got = turnBox({ x: 0.1, y: 0.2, w: 0.3, h: 0.2 }, by);
  for (const side of ['x', 'y', 'w', 'h'] as const) expect(got[side]).toBeCloseTo(expected[side]);
});
it('comes back after a full turn', …)            // four times 90 equals the box, toBeCloseTo
it('keeps a box at the edge inside 0..1', …)     // { x: 0.7, y: 0.9, w: 0.3, h: 0.1 }: x, y >= 0 for each turn
expect(between(270, 90)).toBe(180);
expect(() => parseTurn({ turn: 45 })).toThrow();  // also '90', null, {}
```

- [ ] **Step 2: Run them; expect FAIL** (module missing).
- [ ] **Step 3: Implement the helpers.** 90: `{ x: 1-y-h, y: x, w: h, h: w }`; 180: `{ x: 1-x-w, y: 1-y-h, w, h }`; 270: `{ x: y, y: 1-x-w, w: h, h: w }`; clamp `x`, `y` at 0.
- [ ] **Step 4: Write the migration.** On `asset`: `original_blob_id uuid references blob (id)`, `edits jsonb`, `edits_wanted jsonb`, `edits_error text`, `picture_version integer not null default 0`; check `asset_edits_with_original`: `(edits is null) = (original_blob_id is null)`; index `asset_family_original_blob_idx (family_id, original_blob_id) where original_blob_id is not null`; drop `asset_owner_blob_live_unique` and create `asset_owner_upload_live_unique` unique on `(family_id, owner_id, (coalesce(original_blob_id, blob_id))) where deleted_at is null`. `down` reverses it.
- [ ] **Step 5: Run** `pnpm db:migrate && pnpm db:migrate:down && pnpm db:migrate && pnpm db:types`, then the spec. Expected: PASS, and `schema.ts` has the five columns. (`verify-upload.ts` names the old index's columns and breaks here: change its `onConflict` to the expression now, Task 3 tests it.)
- [ ] **Step 6: Commit** `feat(api): columns for corrected pictures`

### Task 2: The turned file

**Files:**
- Create: `apps/api/src/modules/assets/media/turned-picture.ts`
- Modify: `apps/api/src/modules/assets/media/print-jpeg.ts` (share the tag copying), `media/derivatives.ts` (export `decode`)
- Test: `apps/api/src/modules/assets/media/turned-picture.spec.ts`

**Interfaces:**
- Produces:
```ts
export interface TurnedPicture { path: string; mime: 'image/jpeg' | 'image/png'; width: number; height: number }
export async function turnedPicture(
  exif: ExifTool, heif: HeifDecoder,
  input: { path: string; mime: string }, turn: PictureEdits['turn'], instanceId: string, dir: string,
): Promise<TurnedPicture>;
```

- [ ] **Step 1: Write the failing tests** over the fixtures `exif-orient6.jpg`, `no-exif.jpg`, `photo.heic`, `raw-portrait.dng`, `screenshot.png`, each at 90, 180 and 270:
  - the size is that of `renderDerivatives` for the same file, swapped for 90 and 270;
  - the pixels: both downscaled to 32 × 32 raw, the copy equals the upright source turned by sharp, mean difference below 8;
  - `readMetadata` of the copy gives the same `takenAtLocal`, `takenAtOffset`, `cameraModel`, `latitude`, `longitude` as the source; its orientation is null or 1, and it has no `ThumbnailImage`;
  - `mime` is `image/png` for the PNG, `image/jpeg` for the rest;
  - two calls with different `instanceId` give different bytes; `exif.read(path).InstanceID` is the given one;
  - `corrupt.jpg` rejects with `MediaError`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** `uprightSource` → `decode` to raw pixels (already upright) → a new `sharp(raw).rotate(turn)`: never chain a turn onto EXIF rotation. JPEG quality 95, chroma 4:4:4, flattened on white; PNG keeps alpha. Copy tags as `printJpeg` does, plus `-ThumbnailImage=`, `-ExifImageWidth=`, `-ExifImageHeight=`, `-XMP-xmpMM:InstanceID=<id>`.
- [ ] **Step 4: Run** this spec and `print-jpeg.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): a turned copy of a picture, with its metadata`

### Task 3: One uploaded file, one record

**Files:**
- Modify: `apps/api/src/modules/assets/uploads.service.ts`, `verify-upload.ts`, `trash/trash.service.ts` (restore), `trash/purge.service.ts`, `apps/api/src/modules/identity/member-files.ts`
- Test: `uploads.spec.ts`, `verify-upload.spec.ts`, `trash/` specs, `identity/member-files.spec.ts`; helper in `assets/testing.ts`

**Interfaces:**
- Consumes: `uploadedBlob` (Task 1). `identity` cannot import `assets`: it repeats the `coalesce`.
- Produces:
```ts
// trash/purge.service.ts, taken out of purgeAssets; the caller holds the blobs' locks
export async function dropUnusedBlobs(trx: Transaction<DB>, familyId: string, blobIds: readonly string[]): Promise<void>;
// testing.ts: gives an asset a ready copy directly in the database, objects in storage included
export async function withCopy(app: INestApplication, ctx: FamilyContext, assetId: string, turn?: 90 | 180 | 270): Promise<{ copyId: string; sha256: string }>;
```

- [ ] **Step 1: Write the failing tests**, each on an asset with `withCopy`:
  - init with the uploaded file's sha256 answers `{ status: 'exists', assetId }`; so does init with the copy's;
  - init by another member for a **private** corrected photo answers `upload` for both hashes;
  - a full second upload of the original (init skipped by inserting the upload before the copy was made) ends `done` with the same `assetId`, and the owner has one live asset;
  - trash the corrected photo, upload the original anew, restore: the id is in `alreadyLive`, one live record is left;
  - `restoreMemberFiles` leaves a trashed record alone beside a live one of the same uploaded file;
  - purge of the corrected photo parks the keys of both blobs and all their derivatives in `orphan_object` and deletes both `blob` rows; when another member's asset shows the original's blob, only the copy goes;
  - purge of an uncorrected asset keeps a blob that another asset names as `original_blob_id`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** Init joins the blob on `blob.id in (asset.blob_id, asset.original_blob_id)`. `ownAsset`, the trashed lookup, both restores and `onConflict` use the uploaded blob. `purgeAssets` collects and locks both ids, sorted; `dropUnusedBlobs` counts a blob as used in either column.
- [ ] **Step 4: Run** those specs and `pnpm --filter @swarm-keeper/api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): the uploaded file decides what is a duplicate and what is erased`

### Task 4: The job that makes and shows the copy

**Files:**
- Create: `apps/api/src/modules/assets/show-picture.ts`, `apps/api/src/modules/assets/render-edits.ts`
- Modify: `jobs.ts`, `upload-jobs.ts`, `assets.module.ts`, `cleanup-uploads.ts`
- Test: `render-edits.spec.ts`, `cleanup-uploads.spec.ts`

**Interfaces:**
- Consumes: `turnedPicture`, `dropUnusedBlobs`, `editsOf`, `turnOf`.
- Produces:
```ts
// jobs.ts
export const RENDER_EDITS = 'asset.render-edits';
export const RENDER_RETRY = { retryLimit: 3, retryBackoff: true, expireInSeconds: 30 * 60 };
export interface RenderEditsJob { familyId: string; assetId: string; blobId: string; edits: PictureEdits }
// show-picture.ts: inside the caller's transaction, the asset already locked
export async function showPicture(trx: Transaction<DB>, jobs: JobsService, familyId: string, assetId: string,
  next: { blobId: string; edits: PictureEdits } | null): Promise<void>;   // null: the uploaded file again
export async function requestCopy(trx: Transaction<DB>, jobs: JobsService, familyId: string, assetId: string, edits: PictureEdits): Promise<void>; // writes edits_wanted, clears edits_error, sends the job with a new uuidv7 blob id
// render-edits.ts
@Injectable() export class RenderEdits { run(job: RenderEditsJob, attempt?: JobAttempt): Promise<void> }
```

- [ ] **Step 1: Write the failing tests** (`storedFixture` + `ProcessBlob`, then `requestCopy`, then `run`):
  - after the job: `blob_id` is the job's `blobId`, `original_blob_id` the uploaded one, `edits` `{ turn: 90 }`, `edits_wanted` null, `picture_version` 1; `taken_at_local` and `sort_at` unchanged; the copy's blob is `ready` with three derivatives, swapped `width` and `height`, and a `photo_meta` row equal to the original's but for `blob_id` and `orientation` 1, place ids included;
  - a second turn to 180 starts from the uploaded file (`storage.read` was asked for its key), and the first copy's blob, rows and objects are gone after `PurgeService.sweep`;
  - `showPicture(…, null)` gives `blob_id` back, `original_blob_id` and `edits` null, `picture_version` one more;
  - **a newer request**: two `requestCopy` (90, then 180), the jobs run in both orders, and the first one interrupted between its upload and its settling by the second: the end is always `{ turn: 180 }`, and the storage holds no object of the other;
  - the asset purged while the job runs: the objects are parked, nothing throws;
  - storage fails: attempts below the limit throw; the last sets `edits_error` `EDIT_FAILED`, `edits_wanted` null, and the asset shows what it did;
  - the nightly cleanup sends the job for an `edits_wanted` without a waiting job, and sends none for one that has it.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** `run` does nothing when `edits_wanted` differs from the job's edits. Outside a transaction: read the original, `turnedPicture`, hash, `renderDerivatives`, store under `blobKey` / `derivativeKey` of the job's blob. Settling: lock the asset, then the blobs by id; check `edits_wanted` again (else `orphanKeys`); insert the blob as `ready`, copy `photo_meta` with `insert … select` (not the generated `x24`, `y24`), derivatives, `showPicture`. `showPicture` swaps, bumps `picture_version` and `updated_at`, then `dropUnusedBlobs` for the former copy.
- [ ] **Step 4: Register** the queue in `UploadJobs` with `concurrency: 1` and a comment on why (a 48 MP photo is about 190 MB decoded; its own queue, so that an import does not hold it up). Run the specs. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): make a turned copy and show it instead`

### Task 5: Faces and text follow

**Files:**
- Create: `apps/api/src/modules/assets/turn-faces.ts`
- Modify: `show-picture.ts`, `apps/api/src/modules/assets/index.ts`
- Test: `apps/api/src/modules/faces/turned-photo.spec.ts`, `extract-text.spec.ts`

**Interfaces:**
- Consumes: `turnBox`, `between`, `releaseFaces`, `requestFaces`, `requestText`, `CROP_FACE`.
- Produces: `export async function turnFaces(trx, jobs, familyId, assetId, by: Turn): Promise<void>`, called by `showPicture` after the swap with `between(shown, next)`.

- [ ] **Step 1: Write the failing tests** with the fake face engine of `faces/testing.ts`, for 90, 180, 270 and going back:
  - a named face keeps its id, `person_id` and `named_by`, its box is `turnBox` of the former, and after `FindFaces` on the copy it has the new `blob_face_id`;
  - a refused and a deleted face stay refused and deleted; an open one is grouped anew;
  - a face the engine finds only on the turned picture is added;
  - a drawn face has its turned box, `picture_key` null, and a `face.crop` job; after it, its picture is there;
  - a document that was a photo has its faces turned, and no `face.find` is sent;
  - another member's asset on the same uploaded bytes keeps its faces where they were;
  - text: a document from `ocr-photo.jpg` stored lying on its side (made in the test with sharp) is not found by a word of it with the fake OCR keyed by the picture's proportions; after the turn and `ExtractText` it is.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** Order in `turnFaces`: `releaseFaces` first (it locks and marks averages stale), then the update of every row, `deleted` ones too: turned box, `blob_face_id` null for `found`, `picture_key` null for `drawn`; one `face.crop` job per drawn face. `showPicture` then calls `requestFaces` for a photo or `requestText` for a document, for the blob now shown.
- [ ] **Step 4: Run** the new specs and all of `modules/faces`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): faces and text follow a turned picture`

### Task 6: Routes

**Files:**
- Create: `apps/api/src/modules/assets/edits.service.ts`, `edits.controller.ts`
- Modify: `previews.controller.ts`, `previews.service.ts`, `details.service.ts`, `apps/api/src/modules/documents/documents.service.ts`, both `openapi.ts`, `assets.module.ts`; move `jpegName` from `exports/zip-entries.ts` to `assets/content-disposition.ts` and re-export it
- Test: `edits.spec.ts`, `previews.spec.ts`, `details.spec.ts`, `documents.spec.ts`

**Interfaces:**
- Produces:
```ts
export interface Edits { turn: Turn; wanted: Turn | null; failed: boolean; pictureVersion: number; width: number | null; height: number | null }
EditsService.get(ctx, id): Promise<Edits>
EditsService.set(ctx, id, turn: Turn): Promise<Edits>
```
  Routes: `PUT /assets/:id/edits` (`setAssetEdits`, 200), `GET /assets/:id/edits` (`getAssetEdits`), `GET /assets/:id/file` (`getAssetFile`, 302). `AssetDetails.edits: Edits`, `DocumentDetail.edits: Edits | null` (null for a PDF).

- [ ] **Step 1: Write the failing tests.**
  - Set 90: `{ turn: 0, wanted: 90, failed: false }`; after the job `{ turn: 90, wanted: null, pictureVersion: 1 }` with the sizes swapped.
  - Set 0 on a turned one answers `{ turn: 0, wanted: null }` at once, without a job. Setting the shown turn while another is wanted drops the wanted one. The same request twice sends one job and writes one audit event.
  - `asset.update` with `{ fields: ['turn'] }` in the audit.
  - A PDF, a video, and a photo still processing or failed: `409 EDIT_NOT_SUPPORTED`. `{ turn: 45 }`: 400.
  - A viewer: 403. A member turns a family photo of another: 200. Another's private photo, another family's, one in the trash: 404.
  - **Two members with the same bytes** (one private): each turns alone, and the other's answer to `GET edits` and to details is byte for byte what it was.
  - `/file` gives the original's bytes and name when nothing was turned; for a turned `photo.heic` it gives a JPEG named `photo.jpg`; `/original` gives the HEIC in both cases. Both are `no-store`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** `set` locks through `visibleAssets(...).forUpdate()`, kinds `photo` and `document`, checks existence, then rights, then support. `previews.service.original` joins the blob on `uploadedBlob`.
- [ ] **Step 4: Run** the specs, `pnpm openapi && pnpm api-client:build`. Expected: PASS, and the diff of `openapi.json` only adds.
- [ ] **Step 5: Commit** `feat(api): routes to turn a picture and download either file`

### Task 7: Pictures the browser does not mistake

**Files:**
- Modify (API): `timeline.service.ts`, `timeline-covers.service.ts`, `trash/trash.service.ts`, `albums/albums.service.ts`, `places/map.service.ts` with `circles.ts`, `faces/faces.service.ts`, `faces/groups.service.ts`, `documents.service.ts`, their `openapi.ts`
- Create (web): `libs/web/ui/src/tiles/picture-url.ts`, `libs/web/core/src/pictures/preview-url.ts`
- Modify (web): `photo-tile.ts`, `period-card.ts`, `album-card.ts`, `add-to-album.dialog.ts`, `map-canvas.html`, `media-view.ts`, `viewer.store.ts`, `face-photo.dialog.ts`, `document-card.ts`, `document.page.ts`, and the stores and `testing.ts` files that build these items
- Test: the specs beside each; `picture-url.spec.ts`

**Interfaces:**
- Produces: `pictureVersion: number` on timeline and trash items, document summaries, covers of periods, map circles and `FaceRef`; `coverPictureVersion: number` (0 without a cover) on albums; and
```ts
export function pictureUrl(id: string, what: 'thumb' | 'preview' | 'file', version: number, size?: 256 | 512): string;
// web-core, for what may not import web-ui (web-core itself, the data-access layers)
export function previewUrl(id: string, version: number): string;
```

- [ ] **Step 1: Write the failing tests.** `pictureUrl('a', 'thumb', 0, 256)` is `/api/v1/assets/a/thumb?size=256`; with version 2 `/api/v1/assets/a/thumb?size=256&v=2`; `pictureUrl('a', 'preview', 0)` has no query, with version 2 it is `…/preview?v=2`. A gallery spec in the `feature` layer, which may import both, pins `previewUrl('a', 2) === pictureUrl('a', 'preview', 2)`: a preview loaded ahead must be the one shown. One API test per read above: an asset with `withCopy` comes with version 1. One web test per component above: version 3 is in its `src`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** The API ignores `v`. An album's version is that of the cover shown to this caller, from the same subquery.
- [ ] **Step 4: Run** `pnpm openapi && pnpm api-client:build && pnpm typecheck && pnpm test`, then `grep -rnE "/(thumb|preview)\b" libs/web --include=*.ts --include=*.html`: outside specs and the api-client only `picture-url.ts` and `preview-url.ts` are left. Expected: PASS.
- [ ] **Step 5: Commit** `feat: a changed picture has a new address`

### Task 8: ZIP downloads and the archive export

**Files:**
- Modify: `apps/api/src/modules/exports/build-export.ts`, `exports.service.ts`, `archive-exports.service.ts` (`planFiles`), `build-part.ts` (`readable`), `sidecar.ts`; `apps/web/src/i18n/downloads/{en,ru}.json`
- Test: `build-export.spec.ts`, `build-part.spec.ts`, `sidecar.spec.ts`, `exports.spec.ts`

**Interfaces:** Consumes `uploadedBlob`, `turnBox`, `turnOf`, `withCopy`. Produces `Sidecar.edits: { turn: 90 | 180 | 270 } | null`.

- [ ] **Step 1: Write the failing tests** on a turned `photo.heic`: format `original` holds the uploaded bytes under `photo.heic`, and the export's `bytes` is their size; format `jpeg` holds the copy as `photo.jpg` with the turned size; the archive export holds the uploaded bytes with `edits: { turn: 90 }` in the sidecar, `faces` turned back by 270 to fit them, and the plan counts the uploaded size. An uncorrected asset has `edits: null`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** Hints: en `HEIC and RAW photos become JPEG and keep their date and place; turned photos stay turned; videos stay as they are`; ru `Фото HEIC и RAW станут JPEG и сохранят дату и место съёмки; повёрнутые фото останутся повёрнутыми, видео — как есть`.
- [ ] **Step 4: Run** the exports specs and `pnpm i18n:check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): exports know the uploaded file from the corrected one`

### Task 9: The web's side of turning

**Files:**
- Create: `libs/web/core/src/pictures/picture-turns.ts`, `picture-turns.spec.ts`; export from `libs/web/core/src/index.ts`

**Interfaces:**
- Consumes: `Edits` from the api-client.
- Produces:
```ts
export interface PictureChange { id: string; edits: Edits }
@Injectable({ providedIn: 'root' }) export class PictureTurns {
  press(id: string, edits: Edits): void;                  // 90° more, clockwise
  follow(id: string, edits: Edits): void;                 // a copy asked for earlier or elsewhere: waits for it
  flush(id: string): void;                                // sends what is gathered now
  angle(id: string): number;                              // degrees between the picture shown and the wanted one; grows past 360, so the screen never turns backwards; reads a signal
  busy(id: string): boolean;                              // reads a signal
  retry(id: string): void;                                // the turn that failed, again
  listen(on: { changed: (change: PictureChange) => void; failed?: (id: string) => void }): void; // until the caller's context is destroyed
}
```

- [ ] **Step 1: Write the failing tests** with fake timers and `HttpTestingController`:
  - three presses within 600 ms: one `PUT { turn: 270 }`, `angle` 270 at once; four presses: no request, not busy;
  - `flush` sends without waiting; a press while a request is on its way is sent after it, with the whole turn;
  - polling: `GET edits` every 1 s for 30 s, then every 5 s, until `wanted` is null; a failed poll asks again; after 10 minutes it stops, and the angle stays;
  - when the copy is there: the new preview is loaded (an injectable `PICTURE_LOADER`, `(url) => Promise<void>`, faked here) **before** `changed` is told and `angle` falls to 0; a loader that rejects does not hold it up;
  - `failed: true` or a refused `PUT`: `angle` 0, `failed` told once; `retry` sends the same turn;
  - `follow` with `wanted: 180, turn: 90` has angle 90 and is busy;
  - on an account change everything is forgotten and polling stops.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** The loader is given `previewUrl(id, pictureVersion)`; its real provider loads and decodes an `Image`. `PictureTurns` registers with `onAccountChange`.
- [ ] **Step 4: Run; expect PASS.**
- [ ] **Step 5: Commit** `feat(web): gather turns, ask for the copy and wait for it`

### Task 10: The viewer and the lists behind it

**Files:**
- Modify: `viewer.page.{html,ts,scss}`, `media-view.{html,ts,scss}`, `ui/zoom-geometry.ts`, `feature/photo-zoom.ts`, `data-access/viewer.store.ts`, `timeline.store.ts`, `album.store.ts`, `map.store.ts`, `libs/web/ui/icons.json` (`rotate_right`, then `pnpm icons:build`), `apps/web/src/i18n/gallery/{en,ru}.json`
- Test: the specs beside them

**Interfaces:**
- Consumes: `PictureTurns`, `pictureUrl`, `AssetDetails.edits`.
- Produces: `turnScale(stage: Size, fitted: Size, natural: Size, angle: number): number` in `zoom-geometry.ts`; `patchPicture(change: PictureChange)` in the three list stores.

- [ ] **Step 1: Write the failing tests.**
  - `turnScale`: stage 1000×500, picture fitted 1000×500, natural 2000×1000, 90° → 0.5; stage 1000×1000, fitted and natural 500×250 → 1; 180° → 1.
  - Viewer: the button is there for a photo with `canDescribe` and `status` ready, and not for a video or without the right; pressing it, or R, calls `press`; R does nothing while a text field has the focus, and with Ctrl, Alt or Cmd.
  - While busy: the picture has the angle's transform, no frames of faces, `zoomable` false, Download disabled.
  - After `changed`: details take `edits`, `width`, `height`, `mime`; the faces are read again; the picture's address has the new version; no transform.
  - Going to another photo and closing the viewer call `flush`. A photo opened with `edits.wanted` calls `follow`.
  - Failure: a snack-bar with **Try again**, which calls `retry`.
  - Download goes to `/file`. For a turned photo the wide bar has a menu with both files and More has both items; else a single link.
  - Zoom asks for `pictureUrl(id, 'file', version)`; a turned HEIC, whose copy is a JPEG, is zoomed in any browser.
  - Timeline and album: `patchPicture` changes version and sizes of that one item in place, keeps the order, the selection and the other items' identity, and the month's ratio follows; the map reads its circles again.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** The stage's transform is `rotate(angle) scale(turnScale)`, with a transition from the motion tokens and none under `prefers-reduced-motion`. Strings, en / ru: `Turn` / `Повернуть`; `Download original file` / `Скачать исходный файл`; `Could not turn the picture` / `Не удалось повернуть снимок`; `Try again` / `Попробовать ещё раз`.
- [ ] **Step 4: Run** the gallery's tests, `pnpm lint`, `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Look at it** by CLAUDE.md, "UI verification": the viewer at 1440 and 375 px, compact and large, en and ru: turning, turned, failed, the menu open, Information open, a portrait and a landscape. Fix and repeat until clean.
- [ ] **Step 6: Commit** `feat(web): turn a photo in the viewer`

### Task 11: The document page

**Files:**
- Modify: `libs/web/features/documents/src/feature/document.page.{html,ts,scss}`, `data-access/documents.store.ts`, `apps/web/src/i18n/documents/{en,ru}.json`
- Test: `document.page.spec.ts`, `documents.store.spec.ts`

**Interfaces:** Consumes `PictureTurns`, `pictureUrl`, `DocumentDetail.edits`. Produces `DocumentsStore.patchPicture(change)`.

- [ ] **Step 1: Write the failing tests.** Turn is there for an image one may edit and is ready; not for a PDF, a viewer, or while editing. While busy the page's picture is turned inside its frame and Download is disabled. After `changed` the document is read again (its text line says it is being recognized), and the card behind has the new version. Download goes to `/file` for an image and to `/original` for a PDF; Download original file only when `edits.turn` is not 0. Failure as in the viewer. Leaving calls `flush`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement**, in the order of buttons the spec sketches. The frame keeps its place while turning, so the panel beside it does not jump.
- [ ] **Step 4: Run** the documents' tests, lint, typecheck. Expected: PASS.
- [ ] **Step 5: Look at it** at 1440 and 375 px, en and ru: turning, turned, failed, a PDF, a long title.
- [ ] **Step 6: Commit** `feat(web): turn a document`

### Task 12: End to end, documents, the whole suite

**Files:**
- Create: `apps/web-e2e/tests/turn-pictures.spec.ts`
- Modify: `docs/architecture/backend.md`, `frontend.md`, `authentication.md`, `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`, `CLAUDE.md`, the spec's status

- [ ] **Step 1: Write the scenarios** (en and ru), files through `uniqueJpeg`:
  - upload a landscape photo, open it, press Turn once, wait until Download is enabled; close: its tile is upright (height over width) without a reload, and still after one; Download gives a file whose size is swapped, Download original file the uploaded bytes (`sha256` equal);
  - press Turn three more times: the original's proportions, and no Download original file;
  - an image document with text lying on its side: after Turn it is found by a word (OCR runs for real here: allow 60 s).
- [ ] **Step 2: Run** `pnpm e2e -- turn-pictures.spec.ts`. Expected: PASS in `chromium-en` and `chromium-ru`.
- [ ] **Step 3: Update the documents** as the spec's "Docs in the same change" lists. In `CLAUDE.md`, under Storage: `asset.blob_id` is the file shown; the uploaded one is `coalesce(original_blob_id, blob_id)`, read through `uploadedBlob`; a corrected copy is always made from it.
- [ ] **Step 4: Run everything:** `pnpm lint && pnpm typecheck && pnpm build && pnpm test && pnpm e2e`, and `git status` shows no regenerated file left uncommitted. Expected: all pass.
- [ ] **Step 5: Commit** `docs: turning pictures (A8c)` and `test(e2e): turn a photo and a document`
