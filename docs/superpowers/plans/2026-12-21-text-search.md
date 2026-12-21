# A8b Text extraction, OCR and full-text search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every document gets its text per page (PDF text layer or OCR `rus+eng`), and the Documents search field finds documents by words inside them, with a highlighted snippet and the page number.

**Architecture:** A per-blob `blob_page_text` table (family RLS, generated `tsvector`, GIN) is filled by a new pg-boss job `asset.extract-text` (concurrency 1) that reads the pdf.js text layer and falls back to `tesseract.js` behind an `OcrEngine` interface. `requestText` queues it when a document's blob becomes ready, on Make a document, on a document upload of already-processed bytes, and from a nightly/startup safety net that also backfills. `GET /documents?q=` matches every word in metadata or page text, orders metadata matches first, and returns a `match` snippet built with `ts_headline`.

**Tech Stack:** Kysely migrations, PostgreSQL 18 full-text search, pg-boss, pdfjs-dist + @napi-rs/canvas (worker thread), tesseract.js (WASM) with npm language data, sharp, NestJS, Vitest; Angular 22 + Material + Transloco; Playwright.

**Spec:** `docs/superpowers/specs/2026-12-21-text-search-design.md`

## Global Constraints

- Pages read: at most **100** per blob (`TEXT_PAGE_LIMIT = 100`). A PDF page whose text layer has **fewer than 20 non-space characters** is rendered and OCRed (`MIN_LAYER_CHARS = 20`). OCR images: about 300 DPI, long side at most **3500 px**, grayscale.
- OCR languages `rus+eng`; language data from npm packages installed with the app, never fetched at runtime (`tesseract.js` options: local `langPath`, no cache writes). No OS packages.
- Queue `asset.extract-text`, worker concurrency **1**, retry `{ retryLimit: 3, retryBackoff: true, expireInSeconds: 2 * 60 * 60 }`. Runs as `SYSTEM_ACTOR` in `FamilyDb.run`.
- Safety-net give-up: a blob `text_status = 'pending'` for **3 days** after `text_requested_at` becomes `failed` with `TEXT_FAILED`.
- `text_status`: `null | 'pending' | 'ready' | 'failed'`; error code `TEXT_FAILED` only (deviation from the spec's `TEXT_TIMEOUT`: a page whose OCR times out is stored blank and the job goes on, so one bad page never loses the other 99; the spec is amended in Task 8).
- Search: words are runs of letters/digits (`/[\p{L}\p{N}]+/gu`), lower-cased, `ё`→`е`; up to **8** words; one-letter words and words the `russian` configuration drops (stop words) are removed from the whole query; an empty remainder lists everything. Last word is a prefix (`:*`) when it has ≥ 2 characters.
- Order with `q`: group 1 = every word matches title/tags/people; then the rest by best-page `ts_rank` desc; ties `created_at desc, id desc`. Without `q`: unchanged.
- `match` (additive, only when page text matched): `{ page: number, morePages: number, text: string, highlights: [number, number][] }`, UTF-16 offsets, never HTML. `DocumentDetail.text`: `{ status, pagesRead, pagesWithText }` (additive).
- Search only over live documents the caller sees (`visibleAssets` + `kind = 'document'`).
- Templates hold no literal text; tokens only (no raw colours/px); no `::ng-deep`, `!important`, `.mat-mdc-*`/`.mdc-*` overrides; no fixed widths.
- Copy (exact), `apps/web/src/i18n/documents/{en,ru}.json`:
  - `search`: en `"Search titles, tags, people and text"`, ru `"Поиск по названиям, тегам, людям и тексту"`
  - `card.page`: en `"p. {page}"`, ru `"стр. {page}"`
  - `card.pageMore`: en `"p. {page} and {more} more"`, ru `"стр. {page} и ещё {more}"`
  - `card.openAtPage`: en `"Open the PDF at page {page}"`, ru `"Открыть PDF на странице {page}"` (aria-label/tooltip of the snippet link)
  - `page.text.label`: en `"Text"`, ru `"Текст"`
  - `page.text.pending`: en `"Recognizing text…"`, ru `"Распознаём текст…"`
  - `page.text.onPages`: en `"Text on {count, plural, one {# page} other {# pages}}"`, ru `"Текст на {count, plural, one {# странице} other {# страницах}}"`
  - `page.text.partial`: en `"first {read} of {total} pages read"`, ru `"прочитаны первые {read} из {total} стр."`
  - `page.text.found`: en `"Text found"`, ru `"Текст найден"`
  - `page.text.none`: en `"No text found"`, ru `"Текст не найден"`
  - `page.text.failed`: en `"Could not recognize the text"`, ru `"Не удалось распознать текст"`
- After API route changes: `pnpm openapi && pnpm api-client:build`, commit both. After migrations: `pnpm db:types`, commit `schema.ts`.
- Commits: Conventional Commits, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- A blob purged (trash emptied) while its text job runs: pages must not be written to a deleted blob and the job must end quietly, not retry for hours. → Task 3 test "a blob purged mid-job writes nothing and ends".
- A word that is a stop word in a mixed query (`"свидетельство о рождении"`, `"the passport"`) must not exclude a document whose text has the other words. → Task 4 test "stop words and one-letter words are dropped".
- A query of punctuation only or tsquery syntax (`"&|!:*"`, `"'"`) must not 500. → Task 4 test "query syntax characters are words' separators, never operators".
- Two members holding the same bytes, one private: the other member must not find the private one's document, while the uploader of their own copy finds only their own. → Task 4 security test.
- A worker restart in the middle of a 100-page OCR resumes at the next page instead of starting over. → Task 3 test "a retry resumes after the last page written".

---

### Task 1: Data — `blob_page_text` and `blob.text_*`

**Files:**
- Create: `apps/api/migrations/<timestamp>_text_search.ts` (via `pnpm db:new text_search`)
- Modify (generated): `apps/api/src/database/schema.ts` (`pnpm db:types`)
- Modify: `apps/api/src/modules/assets/archive-tables.spec.ts` (add `blob_page_text` to `ARCHIVE_TABLES`)
- Test: `apps/api/src/modules/assets/trash/trash.spec.ts` (purge drops page text)

**Interfaces:**
- Produces: table `blob_page_text (blob_id uuid FK blob on delete cascade, family_id uuid, page int check >= 1, text text not null, source text check in ('layer','ocr'), created_at timestamptz default now(), primary key (blob_id, page))`, generated `tsv tsvector` and GIN index `blob_page_text_tsv_idx`; `blob.text_status text null check in ('pending','ready','failed')`, `blob.text_error text null`, `blob.text_pages int null`, `blob.text_requested_at timestamptz null`; Kysely names `blobPageText`, `textStatus`, `textError`, `textPages`, `textRequestedAt`.

- [ ] **Step 1: Decide the configuration on the dev Postgres.** Run in `psql "$DATABASE_OWNER_URL"`:
  `select to_tsvector('russian','contracts passports') @@ to_tsquery('russian','contract & passport');` and `select to_tsvector('russian','ёлка') @@ to_tsquery('russian','елка');`.
  Expected: first `t` (Latin words stemmed by `english_stem` in `russian`) → one column `tsv = to_tsvector('russian', replace(lower(text), 'ё', 'е'))`. If the first is `f`, add a second column `tsv_en` with `'english'` and every later "matches page text" condition ORs both. Note the result in the migration's comment.
- [ ] **Step 2: Write the failing tests.** Add `'blob_page_text'` to `ARCHIVE_TABLES` (the existing RLS assertions cover it). In `trash.spec.ts` add `it('purging the last asset of a blob drops its page text')`: seed a document, insert two `blobPageText` rows for its blob, purge it, expect `select count(*) from blob_page_text where blob_id = …` to be `0`.
- [ ] **Step 3: Run** `pnpm --filter @swarm-keeper/api test -- archive-tables trash` → FAIL (table missing).
- [ ] **Step 4: Write the migration** with the columns above, `select enable_family_rls('blob_page_text')` right after `create table`, and the GIN index; `down` drops them. Then `pnpm db:migrate && pnpm db:types`.
- [ ] **Step 5: Run** the same tests → PASS (cascade covers purge; add an explicit delete in `purgeAssets` only if the cascade is not reached).
- [ ] **Step 6: Commit** `feat(api): blob_page_text table and blob text state`.

---

### Task 2: Media — PDF pages and the OCR engine

**Files:**
- Modify: `apps/api/src/modules/assets/media/pdf-render.worker.ts`, `apps/api/src/modules/assets/media/pdf-renderer.ts`
- Create: `apps/api/src/modules/assets/media/ocr.ts`, `apps/api/src/modules/assets/media/ocr.spec.ts`
- Create: `apps/api/src/modules/assets/media/upright-source.ts` (moved out of `process-blob.ts`: `RAW_TYPES`, `head`, `orientLike`, the HEIC/RAW/plain choice)
- Modify: `apps/api/src/modules/assets/process-blob.ts` (uses `uprightSource`), `apps/api/src/modules/assets/assets.module.ts` (provide `OCR_ENGINE`)
- Modify: `apps/api/test/fixtures/make-fixtures.sh`, `apps/api/test/fixtures/README.md`; Create (generated, committed): `apps/api/test/fixtures/ocr-scan.pdf`, `apps/api/test/fixtures/ocr-photo.jpg`, `apps/api/test/fixtures/long.pdf`
- Modify: `apps/api/package.json`, `apps/worker/package.json`, `pnpm-workspace.yaml` (catalog: `tesseract.js`, `@tesseract.js-data/rus`, `@tesseract.js-data/eng`, exact versions)
- Test: `apps/api/src/modules/assets/media/pdf-renderer.spec.ts`, `apps/api/src/modules/assets/media/ocr.spec.ts`

**Interfaces:**
- Produces:
  - `PdfRenderer.pages(path: string, from: number, to: number): AsyncIterable<PdfPage>` with `interface PdfPage { page: number; pageCount: number; text: string; image: RawImage | null }` — `text` is the layer's text (items joined, line breaks kept), `image` is the page rendered for OCR (long side `OCR_MAX_SIDE = 3500`, ~300 DPI from the page box, white background) only when the text has fewer than `MIN_LAYER_CHARS = 20` non-space characters. One worker thread per call, iterating pages and posting one message each; the timeout restarts per page (`PAGE_TIMEOUT_MS = 60_000`); same `MAX_BYTES`, memory and `maxImageSize` limits as `firstPage`; errors as `MediaError` (`PDF_ENCRYPTED`, `PDF_UNREADABLE`, `PDF_TIMEOUT`, `PDF_TOO_LARGE`).
  - `export const OCR_ENGINE = Symbol('OCR_ENGINE')`; `interface OcrEngine { recognize(image: RawImage | { path: string }): Promise<string> }` — returns the text, `''` when the page timed out (`OCR_TIMEOUT_MS = 120_000`; the engine's tesseract worker is terminated and recreated). `class TesseractOcr implements OcrEngine, OnModuleDestroy`: one lazily created tesseract.js worker with `['rus', 'eng']`, local `langPath` resolved from `@tesseract.js-data/*` (`createRequire(import.meta.url).resolve`), no cache writes; input is normalised with sharp (`.rotate()` for paths, grayscale, long side ≤ 3500, PNG).
  - `uprightSource(exif: ExifTool, heif: HeifDecoder, path: string, mime: string, meta: MediaMeta, dir: string): Promise<{ path: string } | { raw: RawImage }>` — the same choice `ProcessBlob.render` makes today (HEIC decoded, RAW's embedded JPEG oriented like the RAW, else the path); throws `MediaError('UNSUPPORTED_FORMAT')` as today.

- [ ] **Step 1: Fixtures.** In `make-fixtures.sh` add `font-dejavu` to `apk add`, then with ImageMagick write `ocr-scan.pdf`: one A4 page at 300 dpi, an image (no text layer) of black DejaVu Sans 60 pt lines `Свидетельство о рождении`, `Иванова Анна Петровна`, `Birth certificate 1956`; and `ocr-photo.jpg`: the same lines on a 1600×1200 image stored rotated 90° with EXIF `Orientation 6`. Also `python3 make_pdf.py long.pdf 101`. Run `sh apps/api/test/fixtures/make-fixtures.sh` (Docker), add both rows to the fixtures README.
- [ ] **Step 2: Write the failing tests.**
  - `pdf-renderer.spec.ts`: `it('reads the text layer page by page and renders no image for it')` — `text.pdf`, `pages(path, 1, 2)` yields `[{ page: 1, pageCount: 2, image: null }, { page: 2, … }]` with `text` containing `'Swarm Keeper test'` and `'Page 2'`; `it('renders a page with no text layer for OCR')` — `ocr-scan.pdf` yields one page with `image` whose long side is ≤ 3500 and ≥ 3000; `it('stops at the asked page')` — `pages(text.pdf, 2, 2)` yields only page 2; `it('fails an encrypted PDF')` → `PDF_ENCRYPTED`.
  - `ocr.spec.ts` (real tesseract, one engine for the file, `afterAll` destroys it): `it('reads Russian and English from a scan')` — render `ocr-scan.pdf` page 1 through `pages`, `recognize(image)` lower-cased contains `'свидетельство'`, `'рождении'`, `'birth'`, `'1956'`; `it('reads a phone photo upright')` — `recognize({ path: 'ocr-photo.jpg' })` contains `'certificate'`; `it('gives an empty text when a page takes too long')` — engine constructed with `{ timeoutMs: 1 }` returns `''` and a following call with a normal engine still works.
- [ ] **Step 3: Run** `pnpm --filter @swarm-keeper/api test -- pdf-renderer ocr` → FAIL.
- [ ] **Step 4: Implement** `pages` (worker mode `{ mode: 'pages', from, to }` next to the existing first-page mode; the worker posts `{ ok: true, page, pageCount, text, image? }` per page then `{ done: true }`), `TesseractOcr` (constructor options `{ timeoutMs?: number }`), `uprightSource`, and switch `ProcessBlob.render` to `uprightSource` + `renderDerivatives`. Install packages with exact versions in the catalog; check the data packages' file layout and point `langPath` at the folder holding `rus.traineddata(.gz)`.
- [ ] **Step 5: Run** `pnpm --filter @swarm-keeper/api test -- pdf-renderer ocr process-blob` → PASS (process-blob unchanged in behaviour).
- [ ] **Step 6: Commit** `feat(api): PDF text layer per page and tesseract.js OCR engine`.

---

### Task 3: The `asset.extract-text` job

**Files:**
- Create: `apps/api/src/modules/assets/extract-text.ts`, `apps/api/src/modules/assets/extract-text.spec.ts`
- Modify: `apps/api/src/modules/assets/jobs.ts`, `apps/api/src/modules/assets/upload-jobs.ts`, `apps/api/src/modules/assets/assets.module.ts`
- Modify: `apps/api/src/modules/assets/testing.ts` (a fake `OcrEngine` override for `startArchiveApp`)

**Interfaces:**
- Consumes: Task 1 columns; Task 2 `PdfRenderer.pages`, `OCR_ENGINE`, `uprightSource`.
- Produces: `EXTRACT_TEXT = 'asset.extract-text'`, `EXTRACT_RETRY = { retryLimit: 3, retryBackoff: true, expireInSeconds: 7200 }`, `interface ExtractTextJob { familyId: string; blobId: string }`, `TEXT_PAGE_LIMIT = 100` in `jobs.ts`; `class ExtractText { run(job: ExtractTextJob, attempt?: JobAttempt): Promise<void> }`; worker registration `jobs.work(EXTRACT_TEXT, …, { concurrency: 1 })`.

- [ ] **Step 1: Write the failing tests** in `extract-text.spec.ts` (real Postgres/Garage via `storedFixture`, handlers called directly, fake OCR returning `'ocr text of <n>'` and counting calls; set `text_status = 'pending'` directly in arrange):
  - `it('reads a text PDF from its layer, page by page')` → 2 rows, `source = 'layer'`, `text` contains `'Swarm Keeper'`; blob `textStatus 'ready'`, `textPages 2`; OCR not called.
  - `it('OCRs a page with no text layer')` → `scan.pdf`: 1 row `source = 'ocr'`.
  - `it('OCRs an image document as page 1')` → `exif-orient6.jpg` stored as a document: 1 row `source = 'ocr'`; the fake received a `{ path }` or `raw` input.
  - `it('reads at most 100 pages')` → fixture `long.pdf` (101 text pages, Task 2) gives 100 rows, `textPages 100`.
  - `it('a retry resumes after the last page written')` → pre-insert page 1, run: page 1 untouched (its text unchanged), page 2 written.
  - `it('skips a blob that is not pending')` (null, ready, failed) → no rows.
  - `it('a blob purged mid-job writes nothing and ends')` → fake OCR deletes the blob (as owner) on first call; run resolves, no rows, no throw.
  - `it('fails for good on the last attempt')` → fake OCR throws; `run(job, { retryCount: 3, retryLimit: 3 })` sets `textStatus 'failed'`, `textError 'TEXT_FAILED'`; with `retryCount: 0` it rethrows.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- extract-text` → FAIL.
- [ ] **Step 3: Implement `ExtractText`**: read blob (`id, mime, storageKey, processingStatus, textStatus, pageCount`); return unless `ready` + `pending`; start page = 1 + max existing page; download original to a temp dir (as `ProcessBlob`); PDF → `pages(path, start, min(pageCount, 100))`, text = layer text or `ocr.recognize(image)`; image → `uprightSource` then `recognize`; each page written in its own `FamilyDb.run` as `insert into blob_page_text select … where exists (select 1 from blob where id = $blob and text_status = 'pending') on conflict do nothing` — zero rows written means the blob is gone or settled: stop. Finish: `update blob set text_status = 'ready', text_pages = <pages read> where id and text_status = 'pending'`. `MediaError` from the PDF (it was readable at processing) → settle `failed TEXT_FAILED` at once. Register the queue in `UploadJobs` with concurrency 1 and a comment why.
- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/api test -- extract-text` → PASS.
- [ ] **Step 5: Commit** `feat(api): extract-text job reads document text per page`.

---

### Task 4: Queueing and the safety net

**Files:**
- Create: `apps/api/src/modules/assets/text-request.ts`, `apps/api/src/modules/assets/text-safety-net.ts`, `apps/api/src/modules/assets/text-request.spec.ts`
- Modify: `apps/api/src/modules/assets/process-blob.ts` (`settle`), `apps/api/src/modules/assets/verify-upload.ts`, `apps/api/src/modules/assets/kind.service.ts`, `apps/api/src/modules/assets/upload-jobs.ts`, `apps/api/src/modules/assets/assets.module.ts`
- Modify: `docs/architecture/backend.md` (pipeline bullet: text job, limits, safety net; tables: `blob_page_text`, `blob.text_*`)

**Interfaces:**
- Consumes: Task 3 `EXTRACT_TEXT`, `EXTRACT_RETRY`.
- Produces: `requestText(trx: Transaction<DB>, jobs: JobsService, familyId: string, blobIds: string[], now?: Date): Promise<string[]>` — sets `text_status = 'pending', text_requested_at = now` where `id in blobIds and text_status is null and processing_status = 'ready'`, sends one job per updated blob in `trx`, returns their ids. `class TextSafetyNet { run(now?: Date): Promise<void> }`, family by family as `SYSTEM_ACTOR`; `TEXT_GIVE_UP = 3 days`; queue `TEXT_SAFETY_NET = 'text.safety-net'` scheduled `'27 3 * * *'` and sent once at worker bootstrap.

- [ ] **Step 1: Write the failing tests** in `text-request.spec.ts` (assert on `blob.text_status` and `pgboss.job where name = 'asset.extract-text'`):
  - `it('processing a blob with a document on it asks for its text')` (via `ProcessBlob.run` on `text.pdf` uploaded as a document) → `pending` + one job; `it('… with only photos on it does not')` → `null`, no job.
  - `it('a document upload of bytes already processed asks for their text')` → upload `no-exif.jpg` as a photo, process, upload the same bytes with `kind: 'document'` by another member → `pending` + one job.
  - `it('Make a document asks once; Move to photos and back asks nothing new')`.
  - `it('the safety net backfills ready documents and leaves photos alone')`.
  - `it('the safety net re-queues a pending blob that lost its job')`, and `it('does not queue twice while a job waits')`.
  - `it('the safety net gives up after 3 days')` → `run(now + 3 days + 1 min)` sets `failed TEXT_FAILED`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- text-request` → FAIL.
- [ ] **Step 3: Implement** `requestText`; call it in `ProcessBlob.settle` after the blob turns `ready` when `exists (asset where blob_id and kind = 'document' and deleted_at is null)`, in `VerifyUpload` after inserting a document asset on a `ready` blob, in `KindService.set` for `kind === 'document'` with the changed assets' blob ids; `TextSafetyNet` mirrors `CleanupUploads` (the `pgboss.job` not-exists check for `EXTRACT_TEXT`). In `UploadJobs`: work `TEXT_SAFETY_NET` (calls `run()`), schedule it, and send one at bootstrap (log, never throw).
- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/api test -- text-request process-blob verify-upload kind` → PASS.
- [ ] **Step 5: Update `backend.md`** (pipeline bullet, data model rows, retention: page text goes with its blob, not synced).
- [ ] **Step 6: Commit** `feat(api): queue text extraction for documents, with a nightly safety net`.

---

### Task 5: Search inside the text (`GET /documents?q=`)

**Files:**
- Create: `apps/api/src/modules/documents/text-search.ts`, `apps/api/src/modules/documents/text-search.spec.ts` (pure parts), `apps/api/src/modules/documents/search.spec.ts` (routes)
- Modify: `apps/api/src/modules/documents/documents.service.ts`, `apps/api/src/modules/documents/document-input.ts` (query cursor for `q`), `apps/api/src/modules/documents/openapi.ts`, `apps/api/src/modules/documents/testing.ts` (`pageText(who, assetId, pages: string[])` seeding `blob_page_text` as the owner of the asset's blob)
- Modify (generated): `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`
- Modify: `docs/architecture/backend.md` (`GET /documents` bullet: search rules, order, `match`, paging)

**Interfaces:**
- Produces:
  - `searchWords(q: string): string[]` — `/[\p{L}\p{N}]+/gu` runs, lower-cased, `ё`→`е`, length ≥ 2, first 8.
  - `highlightRanges(marked: string): { text: string; highlights: [number, number][] }` — strips `\u0002`/`\u0003` markers, ranges in UTF-16 units of the stripped text.
  - `DocumentSummary.match?: { page: number; morePages: number; text: string; highlights: [number, number][] }` (OpenAPI schema `DocumentMatch`, `ref('DocumentMatch')`, nullable/absent).
  - Paging with `q`: the cursor is `o:<offset>` (offset paging; accepted trade-off from the spec); without `q` the existing keyset cursor stays.

- [ ] **Step 1: Write the failing pure tests** (`text-search.spec.ts`): `searchWords('Свидетельство о Рождении, ёлка!')` → `['свидетельство', 'рождении', 'елка']`; `searchWords('&|!:* \'')` → `[]`; 10 words → first 8; `highlightRanges('a \u0002Паспорт\u0003 b 😀 \u0002x\u0003')` → text `'a Паспорт b 😀 x'`, highlights `[[2, 9], [15, 16]]` (the emoji is two UTF-16 units).
- [ ] **Step 2: Write the failing route tests** (`search.spec.ts`, `documentKit` + `pageText`):
  - `it('finds a document by a word on any page, in another form')` — pages `['first', 'second', 'Выданы отделом ОВД района']`, `q=выдан` finds it with `match.page === 3`; text `'The contract'` is found by `q=contracts`.
  - `it('every word must match somewhere: title, tags, people or text')` — title `'Паспорт'`, text `'ОВД'`: `q=паспорт овд` finds it; `q=паспорт загс` does not.
  - `it('the last word matches as a prefix')` — `q=рожд` finds `'рождении'`; `q=р` lists everything (one letter dropped).
  - `it('stop words and one-letter words are dropped')` — title `'Scan 001'`, text `'Свидетельство о рождении'`: `q=свидетельство о рождении` finds it; `q=the passport` finds text `'Passport'`.
  - `it('query syntax characters are words\' separators, never operators')` — `q=&|!:*'` → 200, lists everything; `q=a&b` → 200.
  - `it('metadata matches come first, then text by rank, then newest')`.
  - `it('match: best page, morePages, highlighted fragment')` — words on pages 2 (both words) and 5 (one word): `match.page 2`, `morePages 1`, the highlighted substrings equal the matched words as written in the text (Cyrillic).
  - `it('ё and е are one letter')` — text `'Ёлкин'`, `q=елкин` finds it.
  - `it('no match field when only metadata matched')`.
  - `it('pages with q do not repeat or skip')` — 70 matches, two pages of 60/10, ids disjoint.
  - security: `it('another family\'s text is not found')`; `it('another member\'s private document is not found by its words, while the uploader of the same bytes finds their own')` (the second asset inserted on the first one's blob for the other member, as the owner database does in `documentKit`'s `seed`; one private); `it('a trashed document is not found')`; `it('a document moved to photos is not found by its text')`.
- [ ] **Step 3: Run** `pnpm --filter @swarm-keeper/api test -- text-search search` → FAIL.
- [ ] **Step 4: Implement.** In one SQL round trip drop stop words: `select w from unnest($words) w where numnode(to_tsquery('russian', w)) > 0` (a stop word gives an empty query). Per kept word `w` (last one with `:*` when length ≥ 2), condition `(meta ilike %w% on title / tag names / person names) or exists (select 1 from blob_page_text t where t.blob_id = asset.blob_id and t.tsv @@ to_tsquery('russian', $w))` — words are letters/digits only, passed as parameters. Group 1 flag = every word matched in metadata. Best page via `left join lateral (select page, ts_rank(tsv, any_q) rank, <words matched> n from blob_page_text where blob_id = asset.blob_id and tsv @@ any_q order by n desc, rank desc, page limit 1)`, where `any_q` ORs the words; `morePages` = count of other pages matching `any_q`; fragment = `ts_headline('russian', replace(replace(t.text,'ё','е'),'Ё','Е'), any_q, 'StartSel=\u0002, StopSel=\u0003, MaxWords=30, MinWords=15, MaxFragments=1')`, then `highlightRanges`. Order: group 1 first, rank desc, `created_at desc, id desc`; offset paging. Keep the query unchanged when `q` yields no words. Add `DocumentMatch` to `openapi.ts`; regenerate.
- [ ] **Step 5: Check the plan** with `explain analyze` on a family seeded with 3000 documents × 3 pages (ad-hoc script, not committed): the text condition uses `blob_page_text_tsv_idx` or the `(blob_id, page)` key; total under 200 ms locally. Note the result in the PR.
- [ ] **Step 6: Run** `pnpm --filter @swarm-keeper/api test -- documents search text-search` → PASS; `pnpm openapi && pnpm api-client:build`.
- [ ] **Step 7: Update `backend.md`**, commit `feat(api): search documents by the words inside them`.

---

### Task 6: Text state on the document detail

**Files:**
- Modify: `apps/api/src/modules/documents/documents.service.ts` (`get`), `apps/api/src/modules/documents/openapi.ts`
- Modify (generated): `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`
- Test: `apps/api/src/modules/documents/documents.spec.ts`

**Interfaces:**
- Produces: `DocumentDetail.text: { status: 'pending' | 'ready' | 'failed' | null; pagesRead: number | null; pagesWithText: number | null }` (schema `DocumentText`); `pagesRead = blob.text_pages`, `pagesWithText = count(*) filter (where btrim(text) <> '')` over the blob's pages, `null` unless `ready`.

- [ ] **Step 1: Write the failing test** `it('the detail tells the text state')`: blob `text_status null` → `{ status: null, pagesRead: null, pagesWithText: null }`; `pending` → `{ status: 'pending', … null }`; `ready`, `text_pages 3`, pages `['a', '  ', 'b']` → `{ status: 'ready', pagesRead: 3, pagesWithText: 2 }`; `failed` → `{ status: 'failed', … }`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test -- documents` → FAIL.
- [ ] **Step 3: Implement**, add the schema, `pnpm openapi && pnpm api-client:build`.
- [ ] **Step 4: Run** → PASS. **Commit** `feat(api): document detail tells its text state`.

---

### Task 7: Web — snippet on the card and the search placeholder

**Files:**
- Modify: `libs/web/features/documents/src/ui/document-card.ts`, `document-card.html`, `document-card.scss`
- Create: `libs/web/features/documents/src/ui/snippet.ts` (`snippetParts`)
- Modify: `apps/web/src/i18n/documents/en.json`, `ru.json` (`search`, `card.*`)
- Modify: `docs/design/components/DocumentCard/README.md` (snippet line, PDF link vs image), `docs/architecture/frontend.md` (Documents paragraph: search inside text, snippet)
- Test: `libs/web/features/documents/src/feature/document-card.spec.ts`

**Interfaces:**
- Consumes: Task 5 `DocumentSummary.match` (generated `DocumentMatch`).
- Produces: `DocumentCardData.match?: DocumentMatch | null`; `snippetParts(text: string, highlights: [number, number][]): { text: string; mark: boolean }[]` (ranges clamped and sorted; overlaps merged).

- [ ] **Step 1: Write the failing tests** in `document-card.spec.ts`:
  - `it('shows the snippet with the matched words marked')` — `match { page: 3, morePages: 2, text: 'выдан ОВД района', highlights: [[6, 9]] }` → one `mark` with `'ОВД'`, and `'p. 3 and 2 more'` (en) / `'стр. 3 и ещё 2'` (ru).
  - `it('the PDF snippet opens the original at its page in a new tab')` — `a[data-test="document-snippet"]` `href` ends with `/api/v1/assets/<id>/original?inline=1#page=3`, `target="_blank"`, `rel="noopener"`, aria-label from `card.openAtPage`; the card's main link still routes to `/documents/<id>`; no `a` inside another `a`.
  - `it('an image document shows the snippet without a page, inside the card link')`.
  - `it('no snippet without a match')`.
  - `snippetParts` unit cases: empty highlights, a range at the end, overlapping ranges, out-of-bounds range.
- [ ] **Step 2: Run** from `apps/web`: `ng test --watch=false --filter='DocumentCard'` → FAIL.
- [ ] **Step 3: Implement**: restructure the card into a container with the main `routerLink` anchor and, for PDFs with a match, a sibling snippet anchor; the snippet clamps to 3 lines (`line-clamp`, tokens for spacing and `<mark>` colours — add a highlight token to `docs/design/tokens.json` + `pnpm tokens:build` if none fits). Update copy and docs.
- [ ] **Step 4: Run** the card tests and the full web suite `pnpm --filter @swarm-keeper/web test` → PASS.
- [ ] **Step 5: UI check** (CLAUDE.md "UI verification"): the e2e stack with a temporary spec (the dev owner has 2FA), `/documents?q=…` with snippets, a long Russian fragment, an image document's snippet, no results; 1440 and 375 px; fix and re-shoot until clean.
- [ ] **Step 6: Commit** `feat(web): document cards show where the words were found`.

---

### Task 8: Web — text state on the document page

**Files:**
- Modify: `libs/web/features/documents/src/feature/document.page.html`, `document.page.ts`
- Modify: `apps/web/src/i18n/documents/en.json`, `ru.json` (`page.text.*`)
- Modify: `docs/architecture/frontend.md` (document page: text line), `docs/superpowers/specs/2026-12-21-text-search-design.md` (`TEXT_TIMEOUT` → blank page, as in Global Constraints), `docs/superpowers/specs/2026-12-18-documents-design.md` (the `extracted_text` pointer now names `blob_page_text`)
- Test: `libs/web/features/documents/src/feature/document.page.spec.ts`

**Interfaces:**
- Consumes: Task 6 `DocumentDetail.text`.

- [ ] **Step 1: Write the failing test** `it('tells the text state')` (`data-test="doc-text"` under a `page.text.label` `dt`), one case per row:
  - `null` → no `doc-text`;
  - `pending` → `'Recognizing text…'`;
  - PDF `ready`, `pagesWithText 12`, `pagesRead 12`, `pageCount 12` → `'Text on 12 pages'`;
  - PDF `ready`, `pagesWithText 90`, `pagesRead 100`, `pageCount 340` → `'Text on 90 pages'` and `'first 100 of 340 pages read'`;
  - image `ready`, `pagesWithText 1` → `'Text found'`;
  - `ready`, `pagesWithText 0` → `'No text found'`;
  - `failed` → `'Could not recognize the text'`;
  - ru for `onPages` 1 / 3 / 5 → `'Текст на 1 странице'`, `'Текст на 3 страницах'`, `'Текст на 5 страницах'`.
- [ ] **Step 2: Run** `ng test --watch=false --filter='DocumentPage'` → FAIL.
- [ ] **Step 3: Implement** a `computed` that maps `text` + `mime` + `pageCount` to a key and params; template uses it; copy as in Global Constraints.
- [ ] **Step 4: Run** → PASS; full web suite.
- [ ] **Step 5: UI check**: `/documents/:id` in each state at 1440 and 375 px (en and ru), long Russian line wraps without clipping.
- [ ] **Step 6: Commit** `feat(web): the document page tells whether its text was read`.

---

### Task 9: End to end, docs and verification

**Files:**
- Modify: `apps/web-e2e/tests/documents.spec.ts`
- Modify: `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A8b settled: per-page text, snippet with page, design and plan paths, deferred: own viewer with highlights, global search, fuzzy OCR matching, handwriting), `CLAUDE.md` (Local infrastructure: OCR via `tesseract.js` with language data from npm, no OS packages; the extract-text job runs in the worker)

- [ ] **Step 1: Write the e2e test** `test('a member finds a PDF by a word inside it and opens it at that page')`: upload `text.pdf` with a unique trailing comment (like `uniquePdf`) titled per test, wait for the card's thumbnail, type `keeper` in `documents-search`, expect the card with that title to show `document-snippet` containing a `mark` with text matching `/keeper/i` and the page text (`t('documents.card.page', { page: 1 })` or the `pageMore` form), and its `href` to end with `#page=1` (match whichever page the server picks: assert `/#page=\d+$/`). Runs in `chromium-en` and `chromium-ru`.
- [ ] **Step 2: Run** `pnpm e2e -- documents` (infra up) → PASS in both projects.
- [ ] **Step 3: Full verification**: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, `pnpm openapi && pnpm api-client:build` leaves no diff, `pnpm e2e` green.
- [ ] **Step 4: Manual smoke**: API + worker + web locally (`NODE_ENV=development`, check `ps` for a stray `dist/apps/worker` first); upload a real scanned PDF and a phone photo of a paper as documents; watch "Recognizing text…" become "Text on N pages"; search a Russian word from each; click the PDF snippet and confirm the browser opens at that page (Chromium, and Firefox by hand if available).
- [ ] **Step 5: Docs** (roadmap, CLAUDE.md), **commit** `docs: A8b settled in the roadmap and CLAUDE.md`.
