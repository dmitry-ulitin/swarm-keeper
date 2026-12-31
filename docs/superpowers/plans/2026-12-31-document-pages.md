# Documents of Several Pages (A8d) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Join pictures into one document that is found, shown and deleted as one thing and downloads as one PDF, while every page stays the uploaded picture.

**Architecture:** A document with pages is an asset of its own whose file is a PDF; its pages stay assets, with `kind = 'page'` and a link to the document. `visibleAssets` leaves pages out, so that every list, count and route does by itself; the few places that mean pages ask for them by name. Each change of the pages grows `pages_version` and asks the worker for a new PDF.

**Tech Stack:** NestJS, Kysely, PostgreSQL 18, pg-boss, sharp 0.35, pdfjs-dist (tests only read with it), Angular 22 (signals, NgRx SignalStore), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-31-document-pages-design.md`

## Global Constraints

- Branch `feat/document-pages`. English in code, comments, docs and commits. Conventional Commits with the session's attribution lines.
- 2 to 100 pages. A page has the owner, `visibility`, `deleted_at`, `deleted_by` and `trashed_with_member` of its document, changed in one transaction.
- `page` never appears in an API answer as a kind. Blob ids, file names and titles never go into a log or an audit event.
- Lock order: document, pages by id, blobs by id, faces. A query that locks an asset never joins `blob`.
- Joining, adding, moving, taking out, taking apart: the owner alone, with `asset:update`. Turning, describing, asking for the PDF again: `mayDescribe`.
- PDF: A4 (595.28 × 841.89 pt), portrait or landscape as the picture is shown, margin 10 mm (28.35 pt), picture whole and centred. No EXIF, GPS or XMP. No new dependency.
- API changes are additive. After a route or schema change: `pnpm openapi && pnpm api-client:build`, both files committed. After a migration: `pnpm db:types`, `schema.ts` committed.
- Web: no literal text in templates, en and ru keys together, tokens only, standalone + OnPush + signals, features never import each other.
- API tests need `pnpm infra:up`. One file: `pnpm --filter @swarm-keeper/api exec vitest run <path>`. Never run the API's tests beside the worker's.

## Review Focus

1. **Phone JPEGs that carry more than a picture** (a motion photo's video after the end, a second picture, GPS in EXIF): the PDF opens, shows the picture, and holds none of it (Task 2).
2. **A document whose first PDF is not made yet** shows an image file: it cannot be turned, moved to photos or downloaded as if it were that image (Tasks 3, 4).
3. **A turn asked for just before joining or taking out**: it lands on that page or photo, and the PDF ends up with it (Tasks 3, 5).
4. **An uploaded page that arrives late**: the person left the page, the document's id changed meanwhile, or the same picture is in it already (Task 10).
5. **Two open tabs, or a stale link to a document that became a page**: a message and the current state, never pages lost or doubled (Tasks 5, 9).

---

### Task 1: Columns, and pages left out everywhere

**Files:**
- Create: migration via `pnpm db:new document_pages`; `apps/api/src/modules/assets/pages.ts`
- Modify: `assets/visibility.ts`, `assets/trash/trash.service.ts` (`inTrash`), `assets/verify-upload.ts` (index predicate), `assets/index.ts`, `tags/tags.service.ts`, `assets/people.testing.ts`, `database/schema.ts` (generated)
- Test: `apps/api/src/modules/assets/pages.spec.ts`; the migration in the spec file beside the other migration tests

**Interfaces:**
- Produces, from `assets/index.ts`:
```ts
export const MAX_PAGES = 100;
export interface PageBefore { kind: 'photo' | 'document'; visibility: Visibility }
export function visibleAssets(trx, ctx);      // as before, and page_of is null
export function visibleWithPages(trx, ctx);   // the same without that condition
/** Locks the document of a page, then the asset; alone when it is no page. Answers its document. */
export function lockWithDocument(trx: Transaction<DB>, assetId: string): Promise<{ documentId: string | null } | null>;
/** Ids with those of their pages added; locks nothing. */
export function withPages(trx: Transaction<DB>, ids: readonly string[]): Promise<string[]>;
```
- Test helper in `peopleKit`: `joined(who, pages: Seed[], o?: { title?; visibility?; deleted? }): Promise<{ id: string; pages: { id: string; blobId: string }[] }>`, straight into the database, `pages_version` 1, `pdf_version` null, showing the first page's blob.

- [ ] **Step 1: Write the migration.** On `asset`: `page_of uuid references asset (id)`, `page_number integer`, `page_before jsonb`, `pages_version integer`, `pdf_version integer`, `pdf_error text`; kind check gets `'page'`; checks: `(kind = 'page') = (page_of is not null)`, `page_of`, `page_number` and `page_before` null together, `page_number >= 1`, `pages_version is null or kind = 'document'`; constraint `asset_page_number_unique unique (page_of, page_number) deferrable initially immediate`; `asset_owner_upload_live_unique` made again with `where deleted_at is null and page_of is null and pages_version is null`.
- [ ] **Step 2: Write its `down`.** Lift forced RLS as `asset_edits` does. Pages get `kind` and `visibility` of `page_before`; one whose uploaded file its owner has live elsewhere is deleted; documents with pages are deleted; then the old checks and index, the columns, and RLS forced again.
- [ ] **Step 3: Run** `pnpm db:migrate && pnpm db:migrate:down && pnpm db:migrate && pnpm db:types`. Expected: no error, six columns in `schema.ts`.
- [ ] **Step 4: Write the failing tests**
```ts
it('leaves pages out of everything one lists', …)      // joined() of 2: GET /timeline, /documents, /tags, /albums/…, summary counts, map: no page id, photo count 0, document count 1
it('knows no page by its id', …)                        // POST /assets/delete, /visibility, /kind, /favorite, /restore, PATCH details, album add: 404 NOT_FOUND
it('gives the pictures of a page', …)                   // GET /assets/:page/thumb, /preview, /file, /original: 302 for whoever sees the document, 404 for another member when private
it('locks the document before its page', …)             // lockWithDocument(page) → { documentId }, of a photo → { documentId: null }, unknown → null
it('migrates down with joined documents', …)            // as a plain owner: two photos again, private and family as before, no document
```
- [ ] **Step 5: Run them; expect FAIL** (pages are listed).
- [ ] **Step 6: Implement.** `previews.service.ts` and `edits.service.ts` use `visibleWithPages`; everything else keeps `visibleAssets`. `inTrash` gets `page_of is null`. `lockWithDocument`: read `page_of`, lock the document, lock the asset, read `page_of` again; if another document has it by then, lock that one too (a deadlock is detected, and callers retry). Tag counts name `photo` and `video` instead of `<> 'document'`. Go through every file that has `selectFrom('asset')` outside `visibleAssets` and by-kind queries, and note in the commit message which needed nothing.
- [ ] **Step 7: Run** the spec and the whole API suite. Expected: PASS.
- [ ] **Step 8: Commit** `feat(api): pages of a document, left out of every list`

### Task 2: The PDF file

**Files:**
- Create: `apps/api/src/modules/assets/media/jpeg-parts.ts`, `media/picture-pdf.ts`
- Test: `media/jpeg-parts.spec.ts`, `media/picture-pdf.spec.ts`

**Interfaces:**
```ts
/** The JPEG without what is not picture; null when a PDF cannot hold it as it is. */
export function jpegParts(bytes: Buffer): { data: Buffer; width: number; height: number; components: 1 | 3 | 4; adobe: boolean; icc: Buffer | null; orientation: number } | null;
export interface PdfPicture {
  data: Buffer; filter: 'DCTDecode' | 'FlateDecode';
  width: number; height: number;              // of the stored pixels
  components: 1 | 3 | 4; icc: Buffer | null; inverted: boolean;
  orientation: number;                        // EXIF 1..8, done on the sheet
}
export function pdfPicture(exif: ExifTool, heif: HeifDecoder, input: { path: string; mime: string }, dir: string): Promise<PdfPicture>;
/** The document, sheet by sheet; one picture is held at a time. */
export function writePdf(id: string, pictures: AsyncIterable<PdfPicture>): AsyncGenerator<Buffer>;
```

- [ ] **Step 1: Write the failing tests** for `jpegParts`, over `exif-orient6.jpg`, `no-exif.jpg` and files made with sharp (grey, CMYK, progressive, with a P3 profile)
```ts
expect(parts.data.includes('Exif')).toBe(false);          // also 'http://ns.adobe.com/xap', 'MPF\0'
expect(jpegParts(Buffer.concat([jpeg, mp4]))!.data).toEqual(jpegParts(jpeg)!.data);
expect(scanOf(parts.data)).toEqual(scanOf(jpeg));         // from SOS to EOI: the same bytes
expect(jpegParts(readFileSync(fixture('corrupt.jpg')))).toBeNull();
```
- [ ] **Step 2: Run; expect FAIL. Implement `jpegParts`.** Walk the segments. Keep all but APP1, APP3–APP13, APP15 and COM; keep APP2 only when it starts with `ICC_PROFILE\0` (joined into `icc`, not kept in `data`); keep APP0 and APP14. After SOS skip to the next marker that is not `FF 00` or RST; stop at the first EOI. Only SOF0, SOF1, SOF2 with 8 bits and 1, 3 or 4 components, else null. A profile whose colour space (bytes 16–20) does not fit the components is dropped. Orientation comes from the EXIF, 1 when absent or odd.
- [ ] **Step 3: Write the failing tests** for `pdfPicture` and `writePdf`, reading the result with `pdfjs-dist`
```ts
it.each(['exif-orient6.jpg', 'no-exif.jpg', 'photo.heic', 'raw-portrait.dng', 'screenshot.png'])('puts %s on a sheet', …)
// one page; view 595.28×841.89 or turned, by the picture as shown; the image inside the 10 mm margin, touching it on two sides, proportions within 1 %
it('shows every EXIF orientation upright', …)     // 1..8 made from one picture with four coloured corners; the rendered page's corners compared with sharp's autoOrient
it('keeps a PNG without loss, its transparency on white', …)  // pixels read back equal the flattened original's
it('shows grey and CMYK in the right colours', …) // rendered centre within 12 of 255 of sharp's sRGB
it('tells nothing about the shot', …)             // raw bytes hold no 'Exif', 'xpacket', GPS text or camera name
it('differs by its id alone', …)                  // same pictures, two ids: sizes equal, bytes not
it('does not grow with pages', …)                 // 100 pictures of 3 MB through writePdf: heap + external grows by less than 60 MB
```
- [ ] **Step 4: Run; expect FAIL. Implement.** JPEG: `jpegParts` as it is, else like the rest. PNG: `sharp().flatten('#ffffff').toColourspace('srgb').png()`, its IDAT chunks as one Flate stream with `/Predictor 15`. Everything else: `uprightSource` + `decode` as in `turnedPicture`, JPEG quality 95, 4:4:4, orientation 1, its profile kept when there is one. `/Decode [1 0 1 0 1 0 1 0]` for CMYK with an Adobe marker. The orientation goes into the `cm` matrix. `writePdf` counts offsets, writes the page tree and `xref` last, `/ID` is `id`'s 16 bytes twice; no `/Info`.
- [ ] **Step 5: Run; expect PASS. Commit** `feat(api): write pictures into a PDF, a sheet each`

### Task 3: Making the PDF, and following the pages

**Files:**
- Create: `apps/api/src/modules/assets/pdf-request.ts`, `assets/build-pdf.ts`
- Modify: `assets/jobs.ts`, `upload-jobs.ts`, `assets.module.ts`, `show-picture.ts`, `edits.service.ts`, `render-edits.ts`, `cleanup-uploads.ts`, `previews.service.ts`, `index.ts`
- Test: `assets/build-pdf.spec.ts`, more in `edits.spec.ts`, `render-edits.spec.ts`, `cleanup-uploads.spec.ts`

**Interfaces:**
- Consumes: Task 1 helpers, `pdfPicture`, `writePdf`.
- Produces:
```ts
export const BUILD_PDF = 'document.build-pdf';           // retries as RENDER_RETRY, concurrency 1
export interface BuildPdfJob { familyId: string; assetId: string; version: number; blobId: string }
/** After any change of pages or their pictures; the caller holds the document's lock. */
export function pagesChanged(trx, jobs, familyId: string, documentId: string): Promise<void>;
/** The PDF of the version there is, again. */
export function requestPdf(trx, jobs, familyId: string, documentId: string): Promise<void>;
export type PdfState = 'making' | 'ready' | 'failed';
export const pdfState: RawBuilder<PdfState | null>;      // of `asset`; null without pages
```

- [ ] **Step 1: Write the failing tests** (stored fixtures, the job run by hand as in `render-edits.spec.ts`)
```ts
it('makes the PDF and shows it', …)            // pdf_version 1, blob mime application/pdf, page_count 2, ready, picture_version + 1; thumbs are those of page 1; objects under the job's blobId
it('leaves the first page its file', …)        // the page's blob is still there after settling
it('does nothing for a version that is gone', …)       // pages_version 2, job of 1: no blob, nothing stored
it('throws away a PDF overtaken while it was made', …) // the version grows between reading and settling: objects in orphan_object, state 'making'
it('drops the PDF before it', …)               // second version: the first blob's row gone, its keys in orphan_object
it('says so after the last attempt', …)        // a page's object missing: 'failed', pdf_error PDF_FAILED, retry of the job rethrows before that
it('follows a turned page', …)                 // PUT /assets/:page/edits {turn: 90}: 'making' at once; after the copy pages_version 2 and a BUILD_PDF job; also turning back to 0
it('makes the PDF without a turn that failed', …)      // edits_error on the page: 'ready' again, no new version
it('does not turn the document itself', …)     // PUT /assets/:document/edits before and after the first PDF: 409 EDIT_NOT_SUPPORTED
it('asks at night for a PDF that got lost', …) // behind and no job: one job; failed: none; a job there: none
it('gives no old PDF', …)                      // /original and /file while making or failed: 404 PDF_NOT_READY; ready: 302, file name '<title>.pdf'; ?inline=1 opens
```
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement `pagesChanged` and `requestPdf`.** `pages_version + 1`, `pdf_error` null, `updated_at`; while `pdf_version` is null the document shows page 1's blob (`picture_version + 1` when it changes, the one before through `dropUnusedBlobs`). The job goes with `startAfter: 2` and a blob id chosen here.
- [ ] **Step 4: Implement `BuildPdf`** in the shape of `RenderEdits` (`wanted` before and after, `forget`, last attempt). Pages are read, prepared and written one at a time through `storage.putStream`, hashing and counting on the way. The previews are copies of page 1's objects under the new blob's keys, with its sizes; a kind it lacks is left out.
- [ ] **Step 5: Implement the following.** `EditsService.turn` and `RenderEdits.wanted` call `lockWithDocument` first; `showPicture` asks for text when the kind is `document` or `page`, and calls `pagesChanged` for a page's document.
- [ ] **Step 6: Run** the four specs. Expected: PASS. **Commit** `feat(api): make a document's PDF of its pages, again after each change`

### Task 4: Joining, and reading a document with pages

**Files:**
- Create: `apps/api/src/modules/documents/document-pages.service.ts`, `documents/pages-input.ts`
- Modify: `documents/documents.service.ts`, `documents.controller.ts`, `documents.module.ts`, `document-input.ts`, `openapi.ts`, `testing.ts`, `assets/kind.service.ts`; `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts` (generated)
- Test: `documents/document-pages.spec.ts`

**Interfaces:**
- Produces:
```ts
export function parsePageIds(body: unknown, min: number): string[];   // assetIds: min..100 different uuids; INVALID_REQUEST { field: 'assetIds' }, above 100 TOO_MANY_PAGES { max: 100 } (409)
class DocumentPagesService {
  join(ctx, ids: string[]): Promise<DocumentDetail>;                  // POST /documents/join, 201
  retryPdf(ctx, id: string): Promise<DocumentDetail>;                 // POST /documents/:id/pdf, 200
}
DocumentsService.readIn(trx, ctx, id): Promise<DocumentDetail>;       // id of a page: its document
interface DocumentSummary { …; pdf: PdfState | null }
interface DocumentDetail { …; pages: { id; number; originalName; size; pictureVersion; edits }[] | null; canArrange: boolean }
GET /documents?joinable=true                                          // own, ready, one-file image documents
```

- [ ] **Step 1: Write the failing tests**
```ts
it('joins photos by the time they were taken, then by name', …)   // given out of order; times equal: by name; without a time last
it('makes one document of them', …)      // 201; pages 1, 2; title from page 1's file name (a document's own title if page 1 was one); date null, or the first date among documents; tags of all, people of documents, at most 20 each, in page order
it('takes the pages out of the photos', …)               // timeline empty, GET /documents has one, faces let go and text asked for as POST /assets/kind does
it('is private when one of them is', …)                  // each page_before keeps its own; all private → private, all family → family
it('refuses what cannot be a page', …)   // video, PDF, joined document, page of another: 409 PAGE_NOT_SUPPORTED { id }; processing: PAGE_NOT_READY { id }; another member's family photo: 403; their private one, another family's: 404; one id twice, one id: 400; 101: TOO_MANY_PAGES; nothing changed after each
it('reads as a PDF before there is one', …)  // mime application/pdf, pageCount 2, pdf 'making', edits null, canMoveToPhotos false, size = sum of the pages; after the job: the PDF's size
it('does not become a photo', …)         // POST /assets/kind before the first PDF: 409 KIND_NOT_CONVERTIBLE
it('answers for a page with its document', …)            // GET and PATCH /documents/:pageId → id is the document's
it('shows the pages to the family, to change to the owner', …)  // another member: pages, canArrange false; a viewer too
it('asks for a failed PDF again', …)     // failed → making, one job; ready: nothing; a viewer 403
it('lists what may be added', …)         // joinable=true: no PDF, no joined, no one else's, none processing
it('keeps a turn asked for before', …)   // photo with edits_wanted joined, then its copy settles: the page is turned, pages_version 2
```
- [ ] **Step 2: Run; expect FAIL. Implement.** Locks the photos by id; the new asset copies `owner_id`, name of page 1, `status` ready, `pages_version` 0, then `pagesChanged` makes it 1. Audit `document.join` on the document with `{ pages: n }`. `unlessDeadlocked` around each change.
- [ ] **Step 3: Write the schemas and routes**, all `@RequirePermission('asset', 'update')` but the reads and `pdf` (`read`, then `mayDescribe`). Run `pnpm openapi && pnpm api-client:build`.
- [ ] **Step 4: Run** the documents specs. Expected: PASS. **Commit** `feat(api): join pictures into one document`

### Task 5: Changing the pages

**Files:** Modify: `documents/document-pages.service.ts`, `pages-input.ts`, `documents.controller.ts`, `openapi.ts`, generated files. Test: `documents/change-pages.spec.ts`

**Interfaces:**
```ts
add(ctx, id, ids: string[], at?: number): Promise<DocumentDetail>;   // POST /documents/:id/pages
order(ctx, id, ids: string[]): Promise<DocumentDetail>;              // PUT  /documents/:id/pages
takeOut(ctx, id, pageId: string): Promise<DocumentDetail>;           // DELETE /documents/:id/pages/:pageId
split(ctx, id): Promise<{ assetIds: string[] }>;                     // POST /documents/:id/split
```

- [ ] **Step 1: Write the failing tests**
```ts
it('adds at the end, or where asked', …)                 // at 1, at n + 1; 0 and n + 2: 400 { field: 'at' }; over 100 together: TOO_MANY_PAGES; tags of the added ones stay with them
it('makes a document with pages of a one-picture one', …)  // new id; title, date, tags and people moved over; the old id answers with the new one
it('gives an added picture the document’s visibility', …)  // private into family: family; page_before private; audited as asset.visibility
it('puts pages in another order', …)                     // first page is the cover before the first PDF; text not asked for again; a page missing, twice or foreign: 409 PAGES_CHANGED
it('returns a page to where it was', …)                  // photo to the timeline with its visibility, tags, albums, faces; document to Documents with its own title
it('gives a page the visibility the document got since', …)   // family photo, document made private meanwhile: private
it('is an ordinary document again with one page left', …)     // its id, title, date, tags, people; turnable; the joined record gone, a tombstone, its PDF parked
it('drops a page whose file is live elsewhere', …)       // restored from the trash meanwhile: one record of it, tombstone, no 500; also in split
it('takes a document apart', …)                          // every page back; undoes join exactly
it('puts back what was taken out', …)                    // takeOut of page 1 of 3, then add at 1; of 2, then add to the answer's id
it('takes one change at a time', …)                      // order and takeOut at once: both settle, numbers 1..n without holes
it('is the owner’s alone', …)                            // another member, an admin: 403; on somebody's private one: 404
```
- [ ] **Step 2: Run; expect FAIL. Implement.** Numbers change in one `update … from (values …)`. Taking out calls `requestFaces` and `releaseFaces` for a photo, as `KindService` does. Audit `document.pages` `{ change: 'add' | 'move' | 'remove' }` and `document.split`.
- [ ] **Step 3: Run; expect PASS.** Generated files. **Commit** `feat(api): add, move and take out pages, take a document apart`

### Task 6: One thing in the trash, for the family and for a member who leaves

**Files:** Modify: `assets/trash/trash.service.ts`, `trash/purge.service.ts`, `trash/purge-expired.ts`, `assets/visibility.service.ts`, `identity/member-files.ts`, `exports/departed.ts` (counts), `assets/uploads.service.ts`, `assets/verify-upload.ts`. Test: `assets/pages-together.spec.ts`, more in the specs of uploads and member files.

- [ ] **Step 1: Write the failing tests**
```ts
it('goes to the trash and comes back whole', …)          // one tile, one audit event, pages follow; ids in the answers are the document's
it('comes back whole though a page is live elsewhere', …)   // restored, alreadyLive empty
it('is purged whole', …)                                 // rows, tombstones for all, blobs parked; a blob another asset uses stays
it('is purged by the nightly job, which ends', …)        // more than one batch of assets among them pages
it('never purges a page alone', …)                       // purgeAssets with a page's id: nothing
it('is shown and hidden whole', …)                       // POST /assets/visibility and hiding everything on leaving, live and in the trash; `changed` holds the document's id; page_before.visibility too
it('leaves and returns with its owner', …)               // private: trashed with the member, counted as one file, back whole; family: stays
it('knows a page’s file at upload', …)                   // init and verify: exists / the asset is the document (kind 'document'), as uploaded and as turned; another member learns nothing
it('keeps a trashed document when its page’s file comes again', …)  // the new upload is a record of its own; the document is still in the trash, whole
```
- [ ] **Step 2: Run; expect FAIL. Implement** with `withPages`, locking the document first. `identity` cannot import `assets`: `member-files.ts` says `page_of in (…)` itself, counts and loops only `page_of is null`. `purge-expired` and `empty` choose only `page_of is null`.
- [ ] **Step 3: Run** the spec, then the whole API suite. Expected: PASS. **Commit** `feat(api): a document's pages go where it goes`

### Task 7: Text and search

**Files:** Modify: `documents/text-search.ts`, `documents/documents.service.ts` (`list`, `text`), `assets/text-safety-net.ts`. Test: `documents/pages-search.spec.ts`, `text-safety-net.spec.ts`

**Interfaces:** `fragments(trx, search, pages: { blobId: string; page: number }[])` stays; `bestPage` also answers `blob_id` and `text_page`, where its fragment is, while `page` is the document's own number.

- [ ] **Step 1: Write the failing tests**
```ts
it('finds a word on the second page', …)                 // match.page 2, morePages 0, its fragment
it('finds words spread over two pages', …)               // both needed: found; best page first
it('knows the page after it was moved', …)               // order changed: match.page 1, no new text job
it('finds each document once', …)                        // PDF with text in blob_page_text too: page from the pages alone
it('adds up what was read', …)                           // one pending: pending; one failed, one ready: ready, pagesRead 1; all failed: failed
it('reads pages, never the made PDF', …)                 // safety net: asks for pages' blobs, not the document's; not for those in the trash
```
- [ ] **Step 2: Run; expect FAIL. Implement** one SQL source of a document's text pages used by `textHas`, `bestPage` and `text()`: its own blob's pages when `pages_version` is null, else each page's blob under `page_number`.
- [ ] **Step 3: Check the plan** with `explain analyze` on `pnpm db:demo` data for a one-word search: the text index is used as before. **Run; expect PASS. Commit** `feat(api): search the pages of a document`

### Task 8: The archive export

**Files:** Modify: `exports/archive-exports.service.ts`, `exports/departed.ts`, `exports/part-plan.ts`, `exports/build-part.ts`, `exports/sidecar.ts`. Test: their specs.

- [ ] **Step 1: Write the failing tests**
```ts
expect(entries).toEqual(['Documents/ID card/01 front.jpg', 'Documents/ID card/01 front.jpg.json', 'Documents/ID card/02 back.jpg', …]);
it('gives two documents of one title a folder each', …)  // 'ID card' and 'ID card (2)'
it('describes a page as its document', …)                // sidecar: document { title, date, page: 1, pages: 2 }; tags and people of the document; edits of the page
it('packs no made PDF', …)                               // mine, family and departed; the estimate counts the pages' files
```
- [ ] **Step 2: Run; expect FAIL. Implement.** `PlanFile` gets `page?: { document: string; title: string; number: number; pages: number }`; pages stay together, in order, where the document's `created_at` puts them; two digits, three from 100. One-file documents stay as they are.
- [ ] **Step 3: Run; expect PASS. Commit** `feat(api): export the pages of a document into its folder`

### Task 9: The page of a document with pages

**Files:**
- Create: `libs/web/features/documents/src/feature/document-pages.ts|html|scss`, `ui/confirm-split.dialog.ts|html`
- Modify: `feature/document.page.*`, `ui/document-card.*`, `data-access/documents-api.ts`, `errors.ts`, `apps/web/src/i18n/documents/{en,ru}.json`, `libs/web/ui/icons.json`
- Test: `feature/document-pages.spec.ts`, more in `document.page.spec.ts`, `document-card.spec.ts`

**Interfaces:**
- `DocumentsApi`: `addPages(id, assetIds, at?)`, `orderPages(id, assetIds)`, `takeOutPage(id, pageId)`, `split(id)`, `retryPdf(id)`, `joinable(q?, cursor?)`.
- `DocumentPages` (`sk-document-pages`): inputs `doc`, `busy`; outputs `move: { id; by: -1 | 1 }`, `takeOut: id`, `add` (Task 10 fills its menu). It turns pages itself through `PictureTurns`.

- [ ] **Step 1: Write the failing tests**
```ts
it('shows every page with its number and menu', …)       // first without Up, last without Down; no arranging without canArrange; Turn only with canEdit
it('turns one page', …)                                  // press(page id, its edits); the new picture replaces that page's alone, then the document is read again
it('waits for the PDF', …)                               // making: Download and Open disabled, the line; asked again after 1 s, after 30 s every 5 s; ready: enabled, stops; stops on leaving
it('offers another try', …)                              // failed: line, Try again → retryPdf
it('moves, takes out, with Undo', …)                     // Undo of taking out: addPages(answer.id, [page], number)
it('goes to the document’s new address', …)              // answer.id differs: navigate with replaceUrl; also opening a page's id
it('reads again when the pages have changed elsewhere', …)   // 409 PAGES_CHANGED: message and reload
it('asks before taking apart', …)                        // then /documents, with a message
it('does not open a PDF from a card that is not ready', …)   // pdf 'making': the fragment is part of the card's link
```
- [ ] **Step 2: Run; expect FAIL. Implement.** "Move to photos" is hidden with pages. The size line is `2 pages · 3.1 MB`, an ICU plural. Strings (en / ru): Page {n} / Страница {n}; Move up / Выше; Move down / Ниже; Take out of the document / Вынуть из документа; Take apart / Разобрать документ; Download PDF / Скачать PDF; Preparing the PDF… / PDF готовится…; The PDF could not be made / Не удалось собрать PDF; Add a page / Добавить страницу.
- [ ] **Step 3: Run** the feature's tests and `pnpm i18n:check`. Look at 1440 and 375 px. Expected: PASS, clean. **Commit** `feat(web): the pages of a document`

### Task 10: Adding pages

**Files:**
- Create: `documents/src/data-access/page-uploads.ts`, `feature/choose-documents.dialog.*`, `ui/confirm-show-page.dialog.*`
- Modify: `libs/web/core/src/upload-hub.ts`, `libs/web/features/upload/src/data-access/upload-queue.ts`, `feature/document-pages.*`, `document.page.ts`, strings
- Test: `data-access/page-uploads.spec.ts`, `upload-queue.spec.ts`, `feature/choose-documents.spec.ts`

**Interfaces:**
```ts
// UploadRequest gets, like `taken`:
assets?: (ids: Promise<(string | null)[]>) => void;   // one for each file taken, in order; null: failed, cancelled or unknown
UploadHub.uploadPages(files: readonly File[]): Promise<(string | null)[]>;   // kind 'document'
/** Root: goes on when the page is left. */
class PageUploads { add(documentId: string, files: readonly File[]): void; readonly adding: Signal<ReadonlySet<string>>; onDone(listener: (r: { asked: string; doc: DocumentDetail | null; error?: string }) => void): void }
```

- [ ] **Step 1: Write the failing tests**
```ts
it('tells the ids of what it uploaded, in order', …)     // done, duplicate, failed → [id, id, null]
it('adds the pages when their previews are there', …)    // GET /documents/:id until status is not 'processing'; one addPages with all, in the order chosen
it('adds them after the page was left', …)               // onDone with nobody listening: a message still says so
it('finds the document under its new id', …)             // the first answer's id is used by the next
it('says when a picture is in a document already', …)    // PAGE_NOT_SUPPORTED: message; the others are added
it('makes a photo there already a page, with Undo', …)   // duplicate with kind photo: added; Undo takes it out
it('asks before a private picture is shown to the family', …)   // family document: before choosing a file, and for private ones in the list; not in a personal archive; not for a private document
it('chooses several documents', …)                       // own single pictures but this one; search; more on scrolling; empty text; the button says how many
```
- [ ] **Step 2: Run; expect FAIL. Implement.** The file input takes `image/*,.heic,.heif,.dng` and several files. Signing out or changing the family drops what waits (`onAccountChange`).
- [ ] **Step 3: Run; expect PASS. Look** at the menu, both dialogs and an empty list at 1440 and 375 px. **Commit** `feat(web): add pages to a document`

### Task 11: Joining in Photos

**Files:** Modify: `libs/web/features/gallery/src/ui/selection-bar.*`, `data-access/timeline.store.ts`, the gallery's API service, `feature/timeline.page.*`, `apps/web/src/i18n/gallery/{en,ru}.json`. Test: their specs.

**Interfaces:** `SelectionBar`: input `canJoin`, output `join`, item `data-test="selection-join"` after Make a document. Store: `canJoinSelection`, `joinSelection(): Promise<string>`, `undoJoin(id: string): Promise<void>` (split, then `load()`).

- [ ] **Step 1: Write the failing tests**
```ts
it('offers joining for two or more own photos', …)       // one, a video among them, somebody else's: no
it('joins them and offers Undo and Open', …)             // they leave the timeline, selection cleared; Open → /documents/:id; Undo → split, photos back
it('says that there may be 100 pages at most', …)        // 101 selected: message, no request
it('says when a picture is still being prepared', …)     // PAGE_NOT_READY: its own message, nothing removed
```
- [ ] **Step 2: Run; expect FAIL. Implement.** Join into a document / Объединить в документ; Joined into a document / Объединено в документ.
- [ ] **Step 3: Run; expect PASS. Commit** `feat(web): join photos into a document`

### Task 12: End to end, documents, a last look

**Files:** Create: `apps/web-e2e/tests/document-pages.spec.ts`. Modify: `docs/architecture/backend.md`, `frontend.md`, `authentication.md`, `docs/design/README.md` (glossary: page / страница), `docs/design/components/` (DocumentCard), `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A8d), `CLAUDE.md` (invariants: a document's file may be made of its pages; a page follows its document), the spec's status.

- [ ] **Step 1: Write the scenario** (en and ru): upload two photos with words on them (`ocr-photo.jpg` and one more fixture), join, open, turn page 2, move it up, wait for Download, download and check with pdf.js: 2 sheets in the new order, the first landscape or portrait as turned; find the document by a word of the second picture, with its page number; add an uploaded page; take the document apart; both photos are in Photos.
- [ ] **Step 2: Run** `pnpm e2e` for this file, then the whole suite. Expected: PASS in both languages.
- [ ] **Step 3: Update the docs** listed above, in the present tense, as the code is.
- [ ] **Step 4: Look** at 1440 and 375 px, Compact and Large, en and ru: two pages and ten, making, failed, each menu open, choosing from Documents, a long title, the trash tile, the card. Fix and look again until clean.
- [ ] **Step 5: Run everything**: `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test`, `pnpm openapi && pnpm api-client:build` with a clean `git status`. Expected: all pass, no stale file.
- [ ] **Step 6: Commit** `test(e2e): a document of several pages` and `docs: documents of several pages`
