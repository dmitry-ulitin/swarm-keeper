# Documents, people, tags (A8a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Documents (PDFs and images their owner marked as documents) with a title, date, tags and people; PDF first-page previews; a Documents section with filters, a document page, a People page; Make a document / Move to photos.

**Architecture:** A document is an `asset` with `kind = 'document'` plus a `document_meta` row; tags and people are generic links on `asset`. The `assets` module learns PDFs (upload, worker rendering through a `PdfRenderer` in a worker thread) and the kind switch; the `documents` API module owns `document_meta`, `tag`, `person` and their routes and depends on `assets` (never the reverse). On the web, `feature-documents` holds `/documents`, `/documents/:id` and `/people`; it hands files to the upload queue through `UploadHub` (web-core) with a `kind`, so no feature imports another.

**Tech Stack:** NestJS + Kysely + Postgres RLS, pg-boss worker, `pdfjs-dist` + `@napi-rs/canvas` + sharp, @nestjs/swagger → openapi-typescript, Angular 22 (zoneless, OnPush, Material, Transloco, NgRx SignalStore, Signal Forms), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-18-documents-design.md`

**Deviation from the spec (Claude's call while planning):** the spec moves `UploadQueue` into `web-core`. `web-core` already has `UploadHub` (the gallery enqueues dropped files through it without importing the upload feature), so Documents uses `UploadHub.enqueue(files, { kind: 'document' })` and the queue stays where it is. Task 10 amends the spec's "Shared upload" line.

## Global Constraints

- **Errors** are `{ code, params }`. Reuse `INVALID_REQUEST {field}`, `FORBIDDEN {id}`, `NOT_FOUND {id}`, `UNSUPPORTED_MEDIA_TYPE`. New: `DOCUMENT_NOT_FOUND` (404, any document the caller can't see or a malformed id), `PERSON_NOT_FOUND` (404), `KIND_NOT_CONVERTIBLE {id}` (409: a video, or a PDF asked to become a photo).
- **Visibility:** every read filters through `visibleAssets` (`assets/visibility.ts`); private = owner only, whatever the role. Uploads stay private by default; kind changes never touch visibility.
- **Rights** (service layer, `memberCan` from identity; no new permission statements):
  - kind switch, visibility, delete: the asset owner (existing rules);
  - edit title/date/tags/people: `asset.create` on a family document; the owner only on a private one;
  - person create/rename: `asset.create`; person delete: `asset.manage`.
- **Text limits:** title trimmed 1–300; person name trimmed 1–200; tag name trimmed 1–100, at most 20 tags per document, at most 20 people per document; else `INVALID_REQUEST {field}`. User text is never translated.
- **Tags:** matched case-insensitively per family (`lower(name)`), the first spelling stays. A tag is listed to a caller only if it is on a live document the caller sees.
- **Order:** documents `created_at desc, id desc`; tags by count desc then name; people `order by lower(name), id`.
- **Audit**, same transaction, one event per request: `asset.kind {ids, kind}` (targetType `asset`, one event per id, like visibility), `document.update {fields}` (targetType `asset`), `person.create`, `person.rename {from,to}`, `person.delete` (targetType `person`).
- **Sync:** changing a document's meta, tags or people bumps `asset.updated_at`; deleting a person bumps the linked assets and writes a `person` tombstone.
- **Routes:** every route has `@ApiOperation({ operationId })`, schemas in the module's `openapi.ts` merged in `src/openapi/openapi.ts`; run `pnpm openapi && pnpm api-client:build` and commit both outputs in the task that changes a route; export new schema types from `libs/web/api-client/src/index.ts`.
- **Dependencies:** pinned exactly, the newest versions older than pnpm's release-age guard; runtime deps of API code go in both `apps/api/package.json` and `apps/worker/package.json`. No OS packages.
- **Web:** no literal text in templates; en + ru for every key (`apps/web/src/i18n/documents/{en,ru}.json`), ICU plurals; dates through `Intl`; tokens only; OnPush; no new `::ng-deep`/`!important`/`.mat-mdc-*`; `DocumentsStore` provided on the route; tags, titles and names shown as typed.
- **Docs** are updated in the task that changes what they describe.

## Review Focus

1. **A private document's tag leaks to another member** through `GET /documents/tags`, the `tag` filter or the `q` search (a tag that exists only on A's private document must give B nothing, not even an empty-but-known tag). Test in Task 5.
2. **A PDF that pdf.js chokes on** (encrypted, truncated, a 2000-page or huge-page file, an endless loop): the blob ends `failed` with a code within the timeout, the worker keeps running, the document still lists and downloads. Test in Task 3 (encrypted + truncated fixtures, a renderer that never resolves).
3. **The same bytes as someone else's family photo uploaded to Documents**: the caller ends with their own document on the shared blob; the other member's photo stays a photo in the timeline. Test in Task 2.
4. **A photo in an album, made a document and back**: hidden from the album (count and cover too) while a document, back afterwards, no tombstones written. Test in Task 4.
5. **Concurrent edits of tags on one document** (two members add tags at once): no duplicate `tag` rows per `lower(name)`, no unique-violation 500. Test in Task 5 (two parallel PATCHes with `"Паспорт"` and `"паспорт"`).

---

### Task 1: Tables, fixtures

**Files:**
- Create: `apps/api/migrations/<ts>_documents.ts` (`pnpm db:new documents`)
- Modify: `apps/api/src/database/schema.ts` (`pnpm db:types`)
- Modify: `apps/api/src/modules/assets/archive-tables.spec.ts`
- Modify: `apps/api/test/fixtures/make-fixtures.sh`, `README.md`; Create: `text.pdf`, `scan.pdf`, `encrypted.pdf`, `truncated.pdf`
- Modify: `docs/architecture/backend.md` (section 5: replace the `document_meta` row, add `person` details, `tag`/`asset_tag`/`asset_person`, `upload.kind`, `blob.page_count`, tombstone types)

**Interfaces:**
- Produces (schema, every table `select enable_family_rls(...)` right after create):
  - `person(id uuid pk default uuidv7(), family_id → organization, name text not null, created_by text → user on delete set null, created_at, updated_at timestamptz default now())`, index `person_family_name_idx (family_id, lower(name))`.
  - `tag(id uuid pk default uuidv7(), family_id, name text not null, created_at)`, unique index `tag_family_name_key (family_id, lower(name))`.
  - `asset_tag(family_id, asset_id → asset on delete cascade, tag_id → tag on delete cascade, updated_at)`, primary key `(asset_id, tag_id)`, index `asset_tag_tag_idx (tag_id)`.
  - `asset_person(family_id, asset_id → asset on delete cascade, person_id → person on delete cascade, updated_at)`, primary key `(asset_id, person_id)`, index `asset_person_person_idx (person_id)`.
  - `document_meta(asset_id uuid pk → asset on delete cascade, family_id, title text not null, document_date date null, updated_at)`.
  - `upload.kind text null check (kind in ('photo','video','document'))` — null on old rows means "by mime".
  - `blob.page_count integer null`.
  - index `asset_family_documents_idx on asset (family_id, created_at desc, id desc) where kind = 'document' and deleted_at is null`.
  - tombstone check widened to `('asset','album','album_asset','person')`. `down` reverses all.
- Produces (fixtures, made in the Alpine container with `qpdf` added to `apk add`): `text.pdf` (2 pages, A4, Helvetica text "Swarm Keeper test", written by python3), `scan.pdf` (`magick no-exif.jpg scan.pdf`, 1 page), `encrypted.pdf` (`qpdf --encrypt user owner 256 -- text.pdf`), `truncated.pdf` (first 300 bytes of `text.pdf`).

- [ ] **Step 1:** In `archive-tables.spec.ts` add: rows of `person`, `tag`, `asset_tag`, `asset_person`, `document_meta` of family A are invisible to family B inside `FamilyDb.run` and outside `run`; a second `tag` `'ПАСПОРТ'` after `'паспорт'` in one family fails unique; a tombstone with `entity_type 'person'` inserts. Run `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/archive-tables.spec.ts` → FAIL.
- [ ] **Step 2:** Write the migration; `pnpm db:migrate && pnpm db:types`.
- [ ] **Step 3:** Run the spec → PASS.
- [ ] **Step 4:** Extend `make-fixtures.sh`, run it, describe the new files in `fixtures/README.md`; check `file apps/api/test/fixtures/*.pdf` reports PDF for the first three.
- [ ] **Step 5:** Update `backend.md`; `pnpm typecheck && pnpm lint`.
- [ ] **Step 6:** Commit `feat(api): document, person and tag tables`.

### Task 2: Uploads accept PDFs and documents

**Files:**
- Modify: `apps/api/src/modules/assets/upload-input.ts`, `uploads.service.ts`, `verify-upload.ts`, `openapi.ts` (`UploadInit` gets `kind`, `UploadInitResult` exists-branch gets `kind`)
- Test: `upload-input.spec.ts`, `uploads.spec.ts`, `verify-upload.spec.ts`
- Modify: `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`; `docs/architecture/backend.md` (section 3, upload)

**Interfaces:**
- Produces:
  - `UploadInput` gains `kind: 'photo' | 'video' | 'document'` (always set by `parseUploadInput`): `application/pdf` → `document` (`kind` in the body may be absent or `'document'`); `image/*` → `document` if body `kind === 'document'`, else `photo`; `video/*` → `video`, and body `kind: 'document'` → `UNSUPPORTED_MEDIA_TYPE`; any other body `kind` value → `INVALID_REQUEST {field:'kind'}`. SVG stays refused.
  - `InitResult` exists-branch: `{ status: 'exists'; assetId: string; kind: 'photo' | 'video' | 'document' }`.
  - `init` for `kind === 'document'`: the "exists" lookup considers only the caller's own live assets; for photos/videos it is unchanged. `upload.kind` is stored.
  - `verify-upload`: new asset's `kind` = `upload.kind ?? (mime video → 'video' : 'photo')`; for `document` it also inserts `document_meta { assetId, familyId, title: titleFromName(originalName) }` in the same transaction.
  - `titleFromName(name: string): string` in `apps/api/src/modules/assets/document-title.ts` (in assets, because assets never imports documents), exported from `assets/index.ts`. Strips the last extension, trims, cuts to 300; falls back to the whole name when that leaves nothing.

- [ ] **Step 1:** Tests in `upload-input.spec.ts`: PDF → `kind 'document'`; JPEG + `kind:'document'` → `document`; JPEG → `photo`; MP4 + `kind:'document'` → 415; `kind:'album'` → `INVALID_REQUEST {field:'kind'}`; `titleFromName('Паспорт.scan.pdf') === 'Паспорт.scan'`, `titleFromName('.pdf') === '.pdf'`.
- [ ] **Step 2:** Tests in `uploads.spec.ts` / `verify-upload.spec.ts` (real Postgres + Garage, `uploadClient`, `storedFixture`):
  - uploading `text.pdf` ends in an asset with `kind 'document'`, `visibility 'private'`, `document_meta.title 'text'`, and it is absent from `GET /timeline`;
  - JPEG with `kind:'document'` ends as a document;
  - A owns `no-exif.jpg` as a photo; A's Documents init of the same hash → `{status:'exists', assetId: <photo>, kind:'photo'}`;
  - B owns it as a family photo; A's Documents init → `upload`, and after verify A owns a document on the same `blob_id`, B's asset is still a photo in B's timeline (Review Focus 3);
  - a photo init (no `kind`) of a hash that exists as B's family photo still answers `exists` (unchanged).
- [ ] **Step 3:** Run `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/upload-input.spec.ts src/modules/assets/uploads.spec.ts src/modules/assets/verify-upload.spec.ts` → FAIL.
- [ ] **Step 4:** Implement; `pnpm openapi && pnpm api-client:build`.
- [ ] **Step 5:** Run the specs → PASS; `pnpm --filter @swarm-keeper/api test` → PASS.
- [ ] **Step 6:** Commit `feat(api): uploads accept PDFs and documents`.

### Task 3: PDF previews in the worker

**Files:**
- Create: `apps/api/src/modules/assets/media/pdf-renderer.ts`, `media/pdf-render.worker.ts`, `media/pdf-renderer.spec.ts`
- Modify: `apps/api/src/modules/assets/process-blob.ts`, `process-blob.spec.ts`, `assets.module.ts`, `media/metadata.ts` (`emptyMeta()`)
- Modify: `apps/api/package.json`, `apps/worker/package.json` (`pdfjs-dist`, `@napi-rs/canvas`, exact versions), `pnpm-lock.yaml`
- Modify: `CLAUDE.md` (Local infrastructure bullet on the worker: PDFs render with pdf.js and the prebuilt `@napi-rs/canvas`, no OS packages); `docs/architecture/backend.md` (pipeline line)

**Interfaces:**
- Produces:
  - `export const PDF_RENDERER = Symbol('PDF_RENDERER')`;
  - `interface PdfRenderer { firstPage(path: string): Promise<{ image: RawImage; pageCount: number }> }` — page 1 rendered upright at a scale whose longest side is 2048 px (never above 50 MP), RGBA; throws `MediaError('PDF_ENCRYPTED')` for a password-protected file, `MediaError('PDF_UNREADABLE')` for a broken one, `MediaError('PDF_TIMEOUT')` after 60 s;
  - `class PdfjsRenderer implements PdfRenderer` runs `pdf-render.worker.ts` in a `node:worker_threads` `Worker` per call and `terminate()`s it on timeout. Inside: `pdfjs-dist/legacy/build/pdf.mjs` `getDocument({ data, standardFontDataUrl: <pdfjs-dist>/standard_fonts/, cMapUrl: <pdfjs-dist>/cmaps/, cMapPacked: true, isEvalSupported: false, disableFontFace: true })`, canvas from `@napi-rs/canvas` `createCanvas`, `ctx.getImageData` → `RawImage`. `PasswordException` → `PDF_ENCRYPTED`; any other pdf.js error → `PDF_UNREADABLE`. The worker file path must resolve both in `apps/api` dev/test (`.ts` via Vitest) and in the built `dist` of api and worker: check how the build emits it and add it as an entry if needed.
  - `emptyMeta(): MediaMeta` (all null, `raw: {}`) in `metadata.ts`.
  - `ProcessBlob.process`: `blob.mime === 'application/pdf'` → skip exiftool, `meta = emptyMeta()`, `renderDerivatives({ raw: image })`; `settle` skips the `photo_meta` insert for PDFs and sets `blob.page_count`. Failures go through the existing `fail(ctx, blobId, code)`.
  - Wired as `{ provide: PDF_RENDERER, useClass: PdfjsRenderer }` in `AssetsModule`.

- [ ] **Step 1:** `pdf-renderer.spec.ts`: `text.pdf` → `pageCount 2`, image portrait with height 2048 and A4 ratio (±1 px), not all one colour; `scan.pdf` → `pageCount 1`, landscape 3:2; `encrypted.pdf` → rejects `PDF_ENCRYPTED`; `truncated.pdf` → rejects `PDF_UNREADABLE`; a renderer built with a 200 ms timeout on a worker script that never answers (constructor option `{ timeoutMs, workerUrl }` for tests) → rejects `PDF_TIMEOUT`, and the worker thread is gone.
- [ ] **Step 2:** `process-blob.spec.ts`: a `text.pdf` blob ends `ready` with `thumb_256`, `thumb_512`, `preview_1440` rows, `page_count 2`, no `photo_meta` row, asset `status 'ready'`; `encrypted.pdf` ends `failed` with `processing_error 'PDF_ENCRYPTED'` and the asset `failed` but still returned by `GET /assets/:id/original` (302) (Review Focus 2).
- [ ] **Step 3:** Run both specs → FAIL.
- [ ] **Step 4:** Add the dependencies (exact versions, both package.json files), implement.
- [ ] **Step 5:** Run both specs → PASS; `pnpm build` and run the built worker once against the dev DB with a `text.pdf` upload to see the worker file resolve (`ps` first: no stale `dist/apps/worker` running).
- [ ] **Step 6:** Commit `feat(api): first-page previews for PDFs`.

### Task 4: Make a document / Move to photos; trash and Open PDF

**Files:**
- Create: `apps/api/src/modules/assets/kind.controller.ts`, `kind.service.ts`, `kind.spec.ts`
- Modify: `assets.module.ts`, `openapi.ts` (`KindInput`, `KindResult`), `trash/trash.service.ts` (+ its spec), `previews.controller.ts`, `previews.service.ts`, `content-disposition.ts` (+ specs)
- Modify: `apps/api/src/modules/albums/album-assets.spec.ts` (Review Focus 4)
- Modify: `apps/api/openapi.json`, `libs/web/api-client/src/{schema.ts,index.ts}`; `backend.md` (routes)

**Interfaces:**
- Produces:
  - `POST /assets/kind` `setAssetKind`, `@RequirePermission('asset','update')`, body `{ ids: string[] (parseIds, 1–500), kind: 'document' | 'photo' }` → `{ changed: string[] }`. All or none inside one `FamilyDb.run`: unseen → `NOT_FOUND {id}`; not owner → `FORBIDDEN {id}`; a video, or a `application/pdf` blob asked to be `photo` → `KIND_NOT_CONVERTIBLE {id}`; ids already at that kind are left out of `changed`. To `document`: `insert into document_meta ... on conflict (asset_id) do nothing` with `titleFromName`. Bumps `asset.updated_at`; audit `asset.kind {from,to}` per changed id.
  - Trash: `kind in ('photo','video','document')`; the trash item schema's `kind` enum gains `document`.
  - `GET /assets/:id/original?inline=1`: `contentDisposition(name, 'inline' | 'attachment' = 'attachment')`; inline also passes the blob's mime as the response content type in the presign. Without the flag nothing changes.

- [ ] **Step 1:** `kind.spec.ts`: owner makes two photos documents → both leave `GET /timeline`, `document_meta` exists with titles from names; back to photo → in the timeline again, `document_meta` kept; mixed with B's family photo → 403 and nothing changed; a video → 409 `KIND_NOT_CONVERTIBLE`; a PDF to photo → 409; visibility unchanged both ways; audit rows written.
- [ ] **Step 2:** `album-assets.spec.ts`: a photo that is an album's chosen cover becomes a document → `GET /albums/:id` count drops by one and `coverAssetId` falls back; album items don't list it; back to photo → count, items and cover as before; no `tombstone` rows written.
- [ ] **Step 3:** Trash spec: a trashed document is listed with `kind 'document'` and restores. Previews spec: `?inline=1` redirect URL carries `response-content-disposition=inline` and the PDF content type.
- [ ] **Step 4:** Run the specs → FAIL; implement; `pnpm openapi && pnpm api-client:build`; run → PASS.
- [ ] **Step 5:** Commit `feat(api): switch photos and documents; trash and open documents`.

### Task 5: Documents, tags and people API

**Files:**
- Create in `apps/api/src/modules/documents/`: `documents.controller.ts`, `documents.service.ts`, `document-input.ts`, `tags.ts`, `people.controller.ts`, `people.service.ts`, `rights.ts`, `openapi.ts`, `testing.ts`, `documents.spec.ts`, `people.spec.ts`
- Modify: `documents.module.ts` (imports nothing new; providers/controllers), `documents/index.ts` (export `DOCUMENTS_SCHEMAS`), `src/openapi/openapi.ts`, `apps/api/openapi.json`, `libs/web/api-client/src/{schema.ts,index.ts}`
- Modify: `docs/architecture/backend.md` (routes), `docs/architecture/authentication.md` (document and person rights)

**Interfaces:**
- Consumes: `visibleAssets`, `isUuid`, `parseCursor`-style helpers (write a documents cursor `{createdAt,id}` base64url like `encodeCursor`), `ref`, `ApiErrors` from assets; `memberCan`, `Family`, `RequirePermission` from identity; `recordAuditEvent` from audit.
- Produces (schemas and routes, all `@RequirePermission('asset','read')` at class level):
  - `DocumentSummary { id, title, date: string|null (YYYY-MM-DD), tags: string[] (sorted lower), people: {id,name}[] (sorted by name), visibility, mine: boolean, status: 'processing'|'ready'|'failed', pageCount: number|null, mime, createdAt }`.
  - `Document` = `DocumentSummary & { originalName, size, canEdit, canChangeVisibility, canDelete, canMoveToPhotos }`.
  - `GET /documents?cursor&limit&tag&person&q` `listDocuments` → `{ items: DocumentSummary[], nextCursor: string|null }`; `tag` matches `lower(name)`; `person` is a person id; `q` (trimmed, ≤100) is `ilike '%q%'` (escape `%_\\`) on title, tag names, person names; default limit 60, max 200.
  - `GET /documents/tags` `listDocumentTags` → `{ tags: { name, count }[] }` — counts over live documents the caller sees; tags with count 0 for the caller are absent.
  - `GET /documents/:id` `getDocument`; `DOCUMENT_NOT_FOUND` for anything not a live document the caller sees.
  - `PATCH /documents/:id` `updateDocument` `{ title?, date?: string|null, tagNames?: string[], personIds?: string[] }` (at least one) → `Document`. Tags upserted with `insert ... on conflict (family_id, lower(name)) do nothing` then selected, so parallel requests never 500 (Review Focus 5); links replaced as a set; unknown person id → `PERSON_NOT_FOUND {id}`; date `YYYY-MM-DD`, a real calendar date between 1000-01-01 and today + 1 day. Rights per Global Constraints → `FORBIDDEN`. Audit `document.update {fields: [...changed keys]}`.
  - `GET /people` `listPeople` → `{ people: { id, name, documentCount }[] }` (count = documents the caller sees); `POST /people` `createPerson {name}` → 201 `{id,name,documentCount:0}`; `PATCH /people/:id` `renamePerson {name}`; `DELETE /people/:id` `deletePerson` → 204 (bumps linked assets' `updated_at`, writes the `person` tombstone, cascade removes links).
  - `rights.ts`: `mayEditDocument(ctx, can: { create: boolean }, asset: { ownerId, visibility }): boolean`.

- [ ] **Step 1:** `documents.spec.ts` (seed through the upload kit or direct inserts in `FamilyDb.run`):
  - list shows own private and others' family documents, newest first, pages with the cursor, never photos;
  - `tag`, `person`, `q` filters (Cyrillic `q` case-insensitive: `"паспорт"` finds `"Паспорт Ивана"`);
  - **tag privacy:** A's private document tagged `"онколог"`; B's `GET /documents/tags` lacks it, `?tag=онколог` and `?q=онколог` return nothing for B (Review Focus 1);
  - member edits B's family document title/tags/people/date → 200 and audit; viewer → 403; member on A's private document → `DOCUMENT_NOT_FOUND`; owner on own private → 200;
  - two parallel PATCHes adding `"Паспорт"` and `"паспорт"` → both 200, one `tag` row (Review Focus 5);
  - invalid title/date/too many tags → `INVALID_REQUEST {field}`;
  - another family's document id → `DOCUMENT_NOT_FOUND`; `updated_at` bumps on edit.
- [ ] **Step 2:** `people.spec.ts`: member creates and renames (audits), viewer can't create (403), member can't delete (403), admin deletes → links gone, linked asset `updated_at` bumped, tombstone `person`; other family's person → `PERSON_NOT_FOUND`; `documentCount` excludes others' private documents.
- [ ] **Step 3:** Run `pnpm --filter @swarm-keeper/api exec vitest run src/modules/documents` → FAIL.
- [ ] **Step 4:** Implement; `pnpm openapi && pnpm api-client:build`; update the docs.
- [ ] **Step 5:** Run → PASS; `pnpm --filter @swarm-keeper/api test` → PASS.
- [ ] **Step 6:** Commit `feat(api): documents, tags and people routes`.

### Task 6: Upload queue carries a kind

**Files:**
- Modify: `libs/web/core/src/upload-hub.ts` (+ spec if present)
- Modify: `libs/web/features/upload/src/data-access/{mime.ts, upload-api.ts, upload-queue.ts}` and specs; `feature/upload-item*`, `ui/upload-item.{ts,html}`; `apps/web/src/i18n/upload/{en,ru}.json`
- Modify: `libs/web/features/trash/src/...` tile for `kind 'document'` (format icon when there is no thumb; `description` badge) and its spec

**Interfaces:**
- Produces:
  - `UploadHub.enqueue(files: readonly File[], options?: { kind?: 'document' }): void`; `requests` emits `{ files, kind?: 'document' }`.
  - `mimeFor(file, kind?: 'document'): string | null` — with `'document'`, also `application/pdf` (and `.pdf` by extension); without it unchanged (a PDF dropped on the timeline stays skipped).
  - `UploadItemState.kind: 'photo' | 'video' | 'document'`; new field `convertible: boolean` — true when a document upload answered `exists` with `kind: 'photo'` (the caller's own photo).
  - `UploadApi.setKind(ids: string[], kind: 'document' | 'photo'): Promise<void>` (POST `/api/v1/assets/kind`); `UploadQueue.makeDocument(itemId: string): Promise<void>` → on success the item's `convertible` becomes false and `hub.notifyChanged()`.
  - The upload item shows a **Make a document** text button when `convertible`; keys `upload.item.makeDocument`, `upload.item.isPhoto` ("Already in photos").

- [ ] **Step 1:** Specs: `mimeFor({name:'a.pdf',type:''}, 'document') === 'application/pdf'`, without kind → null; queue spec: enqueue with `{kind:'document'}` sends `kind:'document'` in init; an `exists` answer with `kind:'photo'` → item `duplicate`, `convertible: true`; `makeDocument` calls `setKind([assetId],'document')` and clears `convertible`; upload-item spec renders the button only when convertible; trash tile spec for a document without thumb shows the format icon.
- [ ] **Step 2:** Run `pnpm --filter @swarm-keeper/web test` → FAIL (full suite; `--include` does not work for feature libs).
- [ ] **Step 3:** Implement; add en/ru keys.
- [ ] **Step 4:** Run → PASS; `pnpm lint` (Sheriff + i18n check) → PASS.
- [ ] **Step 5:** Commit `feat(web): the upload queue takes documents`.

### Task 7: Documents list

**Files:**
- Modify: `libs/web/features/documents/package.json` (deps like `features/trash/package.json`), `src/index.ts`
- Create: `src/data-access/{documents-api.ts, documents.store.ts, documents.store.spec.ts, people-api.ts, index.ts, testing.ts}`, `src/ui/{document-card.{ts,html,scss}, document-card.spec.ts, index.ts}`, `src/feature/{documents.page.{ts,html,scss}, documents.page.spec.ts, documents.routes.ts, index.ts}`
- Create: `apps/web/src/i18n/documents/{en,ru}.json`
- Modify: `apps/web/src/app/app.routes.ts`, `apps/web/src/app/shell/shell.{ts,html}` (+ spec: `navSection('/documents/x') === 'documents'`, `'/people' → 'documents'`)
- Modify: `libs/web/ui/icons.json` (+ `label`, `picture_as_pdf`, `search`), `pnpm icons:build`
- Modify: `docs/design/components/DocumentCard/README.md` (no expiry row and status; tags and people caption; lock for private; format icon `picture_as_pdf`/`image`), `docs/architecture/frontend.md` (routes `/documents`, `/documents/:id`, `/people`)

**Interfaces:**
- Produces:
  - `DOCUMENTS_ROUTES: Routes` — `''` → `DocumentsPage`, `':id'` → `DocumentPage` (Task 8), and `PEOPLE_ROUTES` for `/people` (Task 8); both provide the Transloco scope `documents`; `DocumentsStore` provided on the `''` and `':id'` routes' parent.
  - `DocumentsApi` (`list(params): Promise<DocumentPage>`, `tags()`, `get(id)`, `update(id, patch)`, `setKind(ids, kind)`), `PeopleApi` (`list`, `create(name)`, `rename(id,name)`, `remove(id)`), both `providedIn: 'root'` over `HttpClient`, types from `@swarm-keeper/api-client`.
  - `DocumentsStore` (SignalStore): state `{ items, nextCursor, loading, error, tag: string|null, person: string|null, q: string, tags: {name,count}[] }`; methods `load()`, `loadMore()`, `setTag(tag|null)`, `setPerson(id|null)`, `setQuery(q)` (debounced 300 ms in the page, not the store), `removeLocally(ids)`; reloads when `UploadHub.changed()` bumps.
  - `DocumentCard` inputs `doc: DocumentSummary`, output none, links to `/documents/:id`; thumbnail `/api/v1/assets/:id/thumb?size=256` when `status === 'ready'`, else `picture_as_pdf`/`image` icon; caption: tags joined, then people; `lock` icon when `visibility === 'private'`.
  - Header: **Photos | Albums | Documents** (`shell.documents`), `data-test="nav-documents"`.
  - Page: Upload button (`can asset create`) → file input `accept="application/pdf,image/*"` → `hub.enqueue(files, {kind:'document'})`; search field; tag chips (from `tags`) and a person select (from `PeopleApi.list`), each clearable; responsive grid (`repeat(auto-fill, minmax(var(--...), 1fr))` with tokens); load more on scroll sentinel; empty state (no documents yet / nothing matches) and error state.

- [ ] **Step 1:** Specs: store loads, filters reset paging, `loadMore` appends, upload change reloads; card shows thumb vs icon and lock; page renders empty state, chips, and calls `hub.enqueue` with `{kind:'document'}`; shell `navSection`.
- [ ] **Step 2:** Run `pnpm --filter @swarm-keeper/web test` → FAIL.
- [ ] **Step 3:** Implement; en/ru keys with ICU plurals (`documents.count`).
- [ ] **Step 4:** Run → PASS; `pnpm lint && pnpm typecheck` → PASS.
- [ ] **Step 5:** UI verification per CLAUDE.md: `/documents` at 1440 and 375 px, empty, loading, with items (long title, many tags), filter selected, error; fix and re-shoot.
- [ ] **Step 6:** Commit `feat(web): documents list`.

### Task 8: Document page and People page

**Files:**
- Create: `libs/web/features/documents/src/feature/{document.page.{ts,html,scss}, document.page.spec.ts, people.page.{ts,html,scss}, people.page.spec.ts}`, `src/ui/{tag-input.{ts,html}, person-input.{ts,html}, confirm-person-delete.dialog.{ts,html}}` with specs
- Modify: `documents.routes.ts`, `app.routes.ts` (`/people`), i18n files

**Interfaces:**
- Consumes: Task 7 APIs and store; `CanDirective`, `AuthService` from web-core.
- Produces:
  - `DocumentPage` (`httpResource` on `GET /documents/:id`): large preview `/api/v1/assets/:id/preview` (format icon + `documents.processing` / `documents.failed` note otherwise); metadata form (Signal Forms) shown read-only unless `canEdit`, saving on explicit **Save** with **Cancel**: title (required, ≤300), date (Material datepicker, `Intl` display, max today), tags (`TagInput`: chips + autocomplete from `DocumentsStore.tags`, Enter/comma adds, ≤20), people (`PersonInput`: chips + autocomplete from `PeopleApi.list`, last option **Add "<typed>"** creates the person via `PeopleApi.create`); actions: **Download** (`/original`), **Open** (`/original?inline=1`, `target=_blank`, for PDFs), **Show to family / Make private** (`canChangeVisibility`, existing `POST /assets/visibility`, Undo snack), **Move to photos** (`canMoveToPhotos`, `setKind([id],'photo')`, Undo snack, then navigate to `/documents`), **Delete** (`canDelete`, existing trash route, Undo snack, navigate to `/documents`). Save errors map `errors.<code>` keys; `DOCUMENT_NOT_FOUND` shows the not-found state.
  - `PeoplePage` (`/people`, link from the Documents page header): list with names and document counts (ICU plural), inline rename (`can asset create`), delete with a confirm dialog (`can asset manage`) naming the person and the count of linked documents.

- [ ] **Step 1:** Specs: page shows read-only metadata for a viewer; edit + Save sends only changed fields; tag input dedups case-insensitively and caps at 20; person input creates a new person; Move to photos calls `setKind` and offers Undo; Open link only for PDFs; people page rename and delete (dialog) and permission hiding.
- [ ] **Step 2:** Run `pnpm --filter @swarm-keeper/web test` → FAIL; implement; run → PASS; `pnpm lint && pnpm typecheck`.
- [ ] **Step 3:** UI verification: `/documents/:id` (PDF ready, image document, processing, failed, long title, many tags, editing with the datepicker and both autocompletes open) and `/people` (empty, list, rename, delete dialog) at 1440 and 375 px; buttons next to `mat-form-field` aligned; fix and re-shoot.
- [ ] **Step 4:** Commit `feat(web): document page and people`.

### Task 9: Make a document from the gallery

**Files:**
- Modify: `libs/web/features/gallery/src/ui/selection-bar.{ts,html}`, `feature/timeline.page.{ts,html}`, `feature/viewer.page.{ts,html}`, `data-access/{timeline-api.ts, viewer-api.ts}` and specs; `apps/web/src/i18n/gallery/{en,ru}.json`

**Interfaces:**
- Produces:
  - `SelectionBar` input `canMakeDocument = input(false)` (true when every selected item is the caller's own **photo**), output `makeDocument`; a **Make a document** item (`description` icon) in the More menu above the divider.
  - Timeline: on `makeDocument`, `setKind(ids,'document')` → `TimelineStore.removeLocally(ids)`, snack "N moved to documents" (ICU) with **Undo** (`setKind(ids,'photo')` then reload) and **Open** (to `/documents`, when one id: `/documents/:id`).
  - Viewer: More menu **Make a document** for the owner's photo; on success go to the next item (as Delete does), snack with Undo.
  - Album page: no action (album selection keeps its own actions).

- [ ] **Step 1:** Specs: selection bar shows the item only with `canMakeDocument`; timeline removes tiles and Undo restores via reload; viewer action hidden for videos and others' photos.
- [ ] **Step 2:** Run web tests → FAIL; implement; run → PASS; `pnpm lint`.
- [ ] **Step 3:** UI verification: timeline selection More menu and the viewer More menu at 1440 and 375 px, the snack with two actions in ru (longer strings).
- [ ] **Step 4:** Commit `feat(web): make a document from the timeline and the viewer`.

### Task 10: End to end and docs

**Files:**
- Create: `apps/web-e2e/src/documents.spec.ts` (copy `scan.pdf` fixture into the e2e fixtures the way photos are)
- Modify: `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A8 → A8a/A8b rows and section, tags replace types, deferred list from the spec's non-goals), `docs/superpowers/specs/2026-12-18-documents-design.md` (Shared upload line: `UploadHub` with `kind`, queue stays), `docs/design/README.md` glossary (Tag / Тег, Person / Человек), `CLAUDE.md` only if a new rule appeared

- [ ] **Step 1:** Playwright (runs in `chromium-en` and `chromium-ru`): member opens Documents, uploads `scan.pdf`, sees its card get a thumbnail, opens it, sets title "Test certificate", tag "certificate", creates person "Great-grandfather", saves; back on the list, the `certificate` chip filters to it. Second scenario: upload a JPEG on the timeline, select it, More → Make a document; the tile leaves the timeline and the document is listed in Documents; Undo puts it back.
- [ ] **Step 2:** `pnpm e2e` → PASS (infra up, worker built).
- [ ] **Step 3:** Update the docs listed above.
- [ ] **Step 4:** Full check: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, `git status` shows `openapi.json` and `schema.ts` committed.
- [ ] **Step 5:** Commit `test(e2e): documents` and `docs: A8a documents`.
