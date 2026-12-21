# A8b. Text extraction, OCR and full-text search — design

December 21, 2026. Status: draft. Step A8b of `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`, after A8a (documents, people, tags), A8a+ (documents polish) and namesakes.

## Context and why

The owner keeps documents for three reasons (A8a): find a scan fast, **find a paper by a word inside it**, and keep family history. A8a built the first and the third. This step builds the second.

Today nothing reads a document's text. The Documents search field matches the title, tags and person names with `ilike` on the whole query string (`apps/api/src/modules/documents/documents.service.ts`, `list`). The `search` module is an empty Nest module. The worker renders only a PDF's first page, in a worker thread (`apps/api/src/modules/assets/media/pdf-render.worker.ts`). `backend.md` already settles the toolchain: the pdf.js text layer, `tesseract.js` (WASM) with `rus+eng`, and `tsvector` columns with GIN indexes; `pg_trgm` is installed.

## Goals

- Text from every document: the PDF text layer when a page has one, OCR (`rus+eng`) when it does not, OCR for image documents. Stored **per page**.
- The existing search field on `/documents` also searches inside the text. A word matches in any form (Russian and English stemming). Several words must all match. The last word matches as a prefix, so results come while typing.
- Results with a text match show **one snippet** from the best page with the matched words highlighted, and the page number: `«…выдан **ОВД** Центрального района…» · p. 3 and 2 more`. Clicking the snippet opens the PDF in the browser's own viewer at that page. Clicking the card opens the document page, as today.
- With a query: documents whose words all match in the title, tags or people come first, then text matches, best first. Without a query: newest first, as today.
- The document page shows the text state: being recognized / text on N pages / no text found / could not be recognized.
- Documents uploaded before this step get their text once, in the background.

## Non-goals

- A viewer of our own (pdf.js) with highlights on the page, word boxes from OCR. Possible later without rework (the owner picked the snippet option).
- Showing or copying the extracted text on the document page.
- A global `/search` page or search over photos (photos have no text). The `/search` route in `frontend.md` stays for later.
- Handwriting and pre-1918 orthography: tesseract reads them poorly. Such documents are found by title, tags and people only. No special handling.
- OCR on photos in the timeline. A scan in the timeline gets text once it becomes a document (Make a document).
- Fuzzy matching of OCR errors (trigram over the whole text).

## Anti-goals

- Search must never reveal another member's private document, or that a private document with the same bytes exists. Only live documents the caller sees are searched (`visibleAssets`).
- Previews must not wait for OCR.
- Photo processing must not stall behind OCR jobs.
- No OS packages and no network at runtime (the archive will run on a home NAS): language data ships with the app.

## Approaches considered

1. **Text per page on the blob, a separate background job — chosen by the owner.** A `blob_page_text` table (blob, family, page, text, `tsvector`) under family RLS. Text belongs to the bytes, like previews: computed once per blob, even when several assets share it. A pg-boss job `asset.extract-text` runs when a document's blob is ready, after Make a document, and for old documents. Page numbers and "N more pages" come straight from the table.
2. **All the text in one `document_meta` column** (the A8a sketch). Simpler schema, but page numbers would be derived from match positions, "N more" needs parsing the whole text, text is copied per asset, and Make a document re-recognizes bytes already read. Rejected.
3. **OCR inside the existing per-blob processing, with the previews.** Previews of a multi-page scan would wait minutes, and a retry would redo the previews. Rejected.

## Design

### Data (migration `text_search`)

- `blob_page_text`: `blob_id` (FK `blob`, on delete cascade), `family_id`, `page` (1-based int), `text` (not null, may be empty), `source` (`'layer' | 'ocr'`), `created_at`. Primary key `(blob_id, page)`. `select enable_family_rls('blob_page_text')`. Full-text column(s) generated from `text` with GIN indexes (see "Text search configuration" below).
- `blob` gains:
  - `text_status` (`null | 'pending' | 'ready' | 'failed'`), `null` meaning never asked for;
  - `text_error` (code, nullable);
  - `text_pages` (int, nullable): how many pages were read; with `page_count` it tells whether the 100-page cap was hit;
  - `text_requested_at` (timestamptz, nullable): when the text was first asked for; the safety net gives up on it (below). Amended after the builder check.
- Purge: `blob_page_text` goes with its blob (cascade, plus an explicit delete next to `photoMeta` / `blobDerivative` in `purgeAssets` if the code style there needs it). It is derived data: no tombstone, no audit, not synced.
- Document metadata stays in `document_meta` (A8a's note that A8b adds `extracted_text` to it is replaced by this table; docs updated).

### Extraction job

- Queue `asset.extract-text`, payload `{ familyId, blobId }`, runs as the system actor in `FamilyDb.run`. The worker works it with concurrency 1, so other queues (process-blob, transcode) keep moving. Retry: 3 attempts with backoff, expiry about 2 hours.
- **Queued when:**
  - process-blob settles a blob, and at least one asset on it is a document (in the same transaction; sets `text_status = 'pending'`);
  - Make a document (`POST /assets/kind`, `kind = document`) on an asset whose blob is ready and has `text_status` null (same transaction);
  - a document upload whose bytes are already processed (`verify-upload.ts` links it to a ready blob at once) and whose blob has `text_status` null (same transaction);
  - every path above sets `text_status = 'pending'` and `text_requested_at = now()` once; a blob already pending, ready or failed is left alone;
  - a **safety net** that finds ready blobs of live documents with `text_status` null and queues them: run once when the worker starts and nightly (cron next to the existing cleanup jobs). This is also the backfill for documents uploaded before this step. It also re-queues blobs left `pending` with no job (the pattern of `cleanup-uploads.ts`). **Give-up (Claude's call, after the builder check):** a blob still `pending` 3 days after `text_requested_at` (like `PROCESS_GIVE_UP`) is marked `failed` with `TEXT_FAILED` instead of re-queued, so a file that crashes the worker process is not retried forever. (Amended after the final review: only when no job for it waits or runs, so documents waiting behind a long backlog, as on the first start after this step, are never given up.)
- **The job:**
  - Skip unless the blob exists, is `ready`, and `text_status = 'pending'`.
  - PDF: pages 1 to min(page count, 100). For each page, the pdf.js text layer (`getTextContent`). A page with too little text (Claude's call: fewer than 20 non-space characters) is rendered and OCRed instead; `source` says which.
  - Image documents (JPEG, PNG, HEIC, RAW...): decoded upright, the way process-blob decodes them (EXIF orientation, HEIF decoder, RAW embedded JPEG), then OCRed as page 1.
  - OCR: `tesseract.js` with `rus+eng`, behind an `OcrEngine` interface (like `HeifDecoder` and `PdfRenderer`), in a worker thread with a per-page timeout. Language data comes from npm packages installed with the app (`@tesseract.js-data/rus`, `@tesseract.js-data/eng` or equivalent), never fetched at runtime.
  - Render size for OCR: about 300 DPI, capped (Claude's call: a long side of at most 3500 px). Grayscale.
  - Pages are written as they are done, so a retry resumes from the next missing page.
  - At the end, `text_status = 'ready'` and `text_pages`. On the last failed attempt, `text_status = 'failed'` with `TEXT_FAILED`. (Amended while building: a page whose OCR takes longer than the timeout is stored blank and the job goes on, so one bad page never loses the others; there is no `TEXT_TIMEOUT`. After the final review the same holds for a page tesseract refuses and for a PDF page that cannot be rendered in time or in memory.) An encrypted or unreadable PDF never gets here: its blob is already `failed` from processing.
- Moving a document back to photos keeps the blob's text; the search joins documents only, so it drops out of the search. Making it a document again needs no new job.

### Text search configuration

`backend.md` says both `russian` and `english` `tsvector`s, and queries search both. In PostgreSQL the `russian` configuration already stems Latin-script words with the English stemmer (`asciiword → english_stem`). **Left to the builder:** confirm this on our Postgres 18. If it holds, one `russian` column is enough; update `backend.md`. If not, keep two columns and match either.

### Search (`GET /documents?q=`)

- **Normalisation (Claude's call, after the builder check):** `ё` and `е` are the same letter, in the indexed text (the generated column's expression) and in the query; case never matters.
- The query is split into words (up to 8; longer queries are cut). **Words the text search ignores are dropped from the whole query** (Claude's call): stop words of the configuration (`в`, `о`, `и`, `the`, `of`...) and one-letter words, so "свидетельство о рождении" means "свидетельство" and "рождении", on the title, tags and people side too. A query left with no words lists everything, as an empty field does. (Amended after the final review: a query made only of stop words, such as `will` or `она`, searches titles, tags and people with them instead, so a document titled "Will" is still found; dates and numbers in the text are indexed by their parts, so `12.03.1985`, `1985` and `45-06` find them.) Each word must match **somewhere** in the document: the title, a tag or a person name (`ilike` substring, as today, now per word), or the text of any page (full-text match). The last word matches as a prefix (`:*`) when it has at least 2 characters.
- Order with `q`:
  1. documents where every word matches in the title, tags or people;
  2. the rest, by the rank of their best page (`ts_rank`);
  3. ties by `created_at desc, id desc`.
- Paging with `q` (Claude's call): an opaque cursor carrying the position. The builder may use keyset paging over `(group, rank, created_at, id)` or an offset; with an offset, a document added between pages may appear twice. Acceptable for a family archive.
- Each item gets an optional `match` (additive in OpenAPI), present only when the text matched:
  `match: { page: number, morePages: number, text: string, highlights: [start, end][] }`.
  - The best page: the page matching the most words, then by rank, then the lowest page number.
  - `morePages`: other pages of the document where any query word matches.
  - `text`: a `ts_headline` fragment of the best page (about 20–30 words), with plain-text markers that the server turns into `highlights` (character ranges, UTF-16 offsets for the web) and strips. The API never returns HTML.
- `tag` and `person` filters combine with `q` as today.
- Performance: the GIN index serves the text match. Families have hundreds to a few thousand documents, so per-row subqueries over `blob_page_text` filtered by `blob_id` are fine. The builder checks `explain` on a seeded family with a few thousand pages.

### Document detail (`GET /documents/:id`)

Adds (additive) `text: { status: 'pending' | 'ready' | 'failed' | null, pagesRead: number | null, pagesWithText: number | null }`. `pagesRead` can be smaller than `pageCount` when capped; `pagesWithText` counts pages whose text is not blank (amended after the builder check: "no text found" is `pagesWithText = 0`). `null` status: not asked for yet (backfill pending) or the document failed processing.

### Web (`libs/web/features/documents`)

- **DocumentCard:** when `match` is present, a snippet line under the caption: the fragment in quotes, the highlighted ranges in `<mark>` (styled with tokens), then `p. 3` or `p. 3 and 2 more` (ICU plural). For image documents (not PDF) the page part is left out. **PDFs only:** the snippet becomes its own link to the original with `?inline=1#page=N` (a new tab, like Open PDF), so the PDF card's structure changes to avoid nested links; clicking anywhere else opens the document page. **Image documents (Claude's call, after the builder check):** the original is served inline only for PDFs, so the snippet stays part of the card's link to the document page, which shows the image; no API change. The snippet wraps to at most 3 lines; Russian runs longer.
- **List:** the search field's placeholder mentions the text (`Search titles, tags, people and text`). Debounce stays 300 ms. While `q` is set, the list shows the server's order.
- **Document page:** a line in the metadata panel:
  - `pending` → "Recognizing text…";
  - `ready`, PDF, `pagesWithText > 0` → "Text on 12 pages" (`pagesWithText`), plus "first 100 of 340 pages read" when `pagesRead < pageCount`;
  - `ready`, image, `pagesWithText = 1` → "Text found";
  - `ready`, `pagesWithText = 0` → "No text found";
  - `failed` → "Could not recognize the text";
  - `null` → nothing.
  The page does not poll for text in this step (Claude's call); a reload shows the new state.
- Translations in `i18n/documents/en.json` and `ru.json`, ICU plurals.
- The browser's PDF viewer: Chrome and Firefox honour `#page=N` after the 302 to the presigned URL. The builder checks this in Playwright (Chromium) and by hand in Firefox; Safari is best effort.

### Docs updated in the same change

`docs/architecture/backend.md` (`blob_page_text`, `blob.text_*`, the job, the search rules, the configuration decision), `frontend.md` (search, snippet, text state), `docs/design/components/DocumentCard/README.md` (snippet line), the roadmap (A8b settled), the A8a design's pointer to `extracted_text`, `CLAUDE.md` (tesseract language data comes from npm, no OS packages; the new job).

## Tests

- **API (Vitest, real Postgres and Garage):**
  - text-layer PDF → pages with `source = 'layer'`;
  - scanned PDF and an image document → OCR text containing known Russian and English words (fixtures with known text: extend `make-fixtures.sh`);
  - the 100-page cap and `text_pages`;
  - resume after a failed attempt;
  - safety net queues old documents and leaves photos alone;
  - Make a document queues; Move to photos drops the document out of the search;
  - search: word forms, AND across title, tags and text, prefix on the last word, metadata matches first, snippet, page, `morePages`, highlights offsets with Cyrillic;
  - security:
    - another family's text is not found;
    - another member's private document is not found by its words;
    - a member who uploaded the same bytes finds only their own document;
    - a trashed document is not found.
  - Most tests use a fake `OcrEngine`. One test runs real tesseract.js on a small fixture.
- **Web (Vitest):** `DocumentCard` snippet rendering (highlights, page text, no page for images, long text), the document page's text line in each state.
- **Playwright (en + ru):** upload a text-layer PDF in Documents, search a word from its text, see the snippet with the highlight and page number, and the snippet link pointing at `#page=N`. A text PDF keeps e2e fast; OCR is covered by the API tests.

## Verification

- `pnpm lint && pnpm typecheck && pnpm test`, `pnpm openapi && pnpm api-client:build` committed, `pnpm e2e`.
- Run the API, worker and web locally; upload a real scanned PDF and a phone photo of a paper; watch the text state change; search by a word from each.
- Screenshots of `/documents` with a query (snippets, long Russian fragment, no results) and `/documents/:id` in each text state, at 1440 and 375 px, per the UI verification rules in `CLAUDE.md`.

## Left to the builder

- One or two `tsvector` columns (see above).
- Keyset or offset paging with `q`.
- The exact text-layer threshold, OCR DPI and cap, timeouts and memory limits for the OCR thread.
- Whether tesseract.js orientation detection works with the shipped data; if not, sideways scans stay as they are in this step.
- The `ts_headline` options (fragment size, number of fragments).
