# A8a. Documents, people, tags — design

December 18, 2026. Status: approved by the owner (December 18, 2026). Step A8 of `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`, split into **A8a** (this: documents, people, tags, PDF previews) and **A8b** (text extraction, OCR rus+eng, full-text search with highlighting).

## Context and why

The archive holds photos and videos only: the server refuses anything but `image/*` / `video/*` (`apps/api/src/modules/assets/upload-input.ts`), the `documents`, `search` modules and the `documents` web feature are empty. `asset.kind` already allows `document`, and the timeline, trash and albums already filter `kind in ('photo','video')`, so a document drops out of them by itself.

The owner wants documents for three things: **find a scan fast** (a passport now — open, download, send), **find a paper by a word inside it** (A8b), and **keep family history** (old certificates and papers of ancestors). Expiry dates do not matter to them. Documents arrive as scanner PDFs, phone photos of paper, electronic PDFs with a text layer, and scans already uploaded to the timeline as photos.

## Goals (A8a)

- A document is a file (PDF or image) its owner marked as a document: `asset.kind = 'document'`. It lives in **Documents**, never in the timeline.
- Two ways in: upload in Documents, and **Make a document** on the owner's photo (viewer and timeline selection); **Move to photos** turns it back.
- A document has a **title**, **tags**, **people** and an optional **date** (for family history; not the capture time).
- **People**: a family list of persons (a name only), created from the document form, renamed on a People page. A person is not necessarily a user (great-grandfather, a child).
- **Tags** replace the fixed type list from `backend.md` (owner's decision): free text, not translated, generic on any asset, so photos can get them later. In A8a the UI shows tags on documents only.
- PDF first-page preview (thumb 256/512, preview 1440) made in the worker; images use the existing photo path.
- Documents list with filters by tag and person and a title/tag/person text filter; document page with the page preview, metadata, edit, download, Open PDF (the browser's own viewer), visibility toggle, delete to trash.

## Non-goals (A8a)

- OCR, text extraction, full-text search, pdf.js viewer with highlights → **A8b**.
- Number, issued by, expiry date, expiry status and reminders (owner: not needed). `DocumentCard` loses its expiry row; the docs are updated.
- Tags on photos and a tag filter in the timeline (later small step).
- Gluing several phone photos into one multi-page document; page reordering.
- Linking a person to a user account; people on photos; family tree.
- Documents in albums (album routes keep refusing non-photo/video).

## Anti-goals

- A tag or person name must not reveal someone's private document to others.
- No OS packages (owner chose "all in Node", like the WASM HEIC decoder).
- The timeline must not slow down or change for photo-only families.

## Approaches considered (toolchain)

1. **All in Node — chosen by the owner.** `pdfjs-dist` (Apache-2.0) + `@napi-rs/canvas` (prebuilt, MIT) render the first page in the worker; A8b uses pdf.js for the text layer and `tesseract.js` (WASM) for OCR behind an `OcrEngine` interface (like `HeifDecoder`). No change to dev hosts or CI; OCR slower, deskew is ours.
2. System tools (poppler now, ocrmypdf + tesseract-rus in A8b): best quality, but apt packages on host, CI and image. Rejected.
3. A separate ocrmypdf container behind the queue: same quality, one more service in dev and CI. Rejected.
4. mupdf WASM: rejected for its AGPL licence.

## Design

### Data (migration `documents`)

- `person` — `id`, `family_id`, `name` (trimmed, 1–200), `created_by`, `created_at`, `updated_at`. RLS via `enable_family_rls`. Synced table.
- `tag` — `id`, `family_id`, `name` (trimmed, 1–100), unique on `(family_id, lower(name))`; `created_at`. RLS.
- `asset_tag` — `family_id`, `asset_id`, `tag_id`, `name` (the spelling this link was given; amended after review: showing `tag.name`, the first spelling, would tell one member how another typed a tag on a private document), `updated_at`; unique `(asset_id, tag_id)`. RLS. Goes with the asset on purge (cascade; no own tombstone — see the sync note below).
- `asset_person` — `family_id`, `asset_id`, `person_id`, `updated_at`; unique `(asset_id, person_id)`. RLS.
- `document_meta` — `asset_id` (PK, FK asset), `family_id`, `title` (1–300), `document_date` (`date`, nullable), `updated_at`. RLS. A8b keeps the text per page in `blob_page_text` instead (design `2026-12-21-text-search-design.md`). The fixed `type`, number, issued by, expiry columns from `backend.md` are dropped from the model (docs updated).
- Index `asset_family_documents_idx` on `(family_id, created_at desc, id desc)` where `kind = 'document' and deleted_at is null`.
- **Claude's call:** tags and people are part of the asset's synced state: changing them bumps `asset.updated_at`, so A9 sync needs no tombstones for links. Deleting a person bumps the affected assets and writes a `person` tombstone (the tombstone `entity_type` check gains `person`).
- **Claude's call:** no tag rename or delete in A8a. A tag disappears from every list once no visible live asset carries it, so a misspelt tag goes away when it is removed from its documents. Tag names are matched case-insensitively per family; each document keeps the spelling it was given, and lists show spellings from documents the caller sees.

### Upload and conversion

- Upload init accepts `application/pdf` in addition to `image/*` / `video/*`, and an optional `kind: 'document'` (additive). A PDF is always a document; an image is a document only when `kind` says so; video can't be a document (`UNSUPPORTED_MEDIA_TYPE`). `verify-upload` stores `asset.kind` from the upload row (new column `upload.kind`) and creates `document_meta` with `title` = original file name without extension.
- **Visibility:** a document upload is private, like every upload since A6b; Make a document and Move to photos never change visibility.
- **Dedup in a Documents upload (Claude's call)**, "already exists" rules unchanged in what they reveal:
  - the caller already has it as a document → `exists`, the item links to it;
  - the caller has it as their own photo → `exists` with that asset id, and the item offers **Make a document** (nothing converted silently);
  - anything else (another member's family photo or document, someone's private file) → the caller gets their own document asset on the same blob, as for any other duplicate today. A document upload always ends with a document the caller owns.
- `POST /api/v1/assets/kind` `{ ids, kind: 'document' | 'photo' }` — owner of each asset only, all or none, photos (not videos) ↔ documents; converting to a document creates `document_meta` (title from the name), back to photo keeps `document_meta`, tags and people (harmless, restored if converted again). Audit `asset.kind { ids, kind }`. Undo on the web.
- **Albums (Claude's call):** a photo that becomes a document keeps its `album_asset` rows; album queries already filter `kind in ('photo','video')`, so it is hidden from the album and comes back on Move to photos (and Undo). A chosen cover that is now a document counts as no cover (automatic) while it stays one. No tombstones, since nothing is deleted.
- The worker: blob processing branches on `blob.mime === 'application/pdf'`: pdf.js + `@napi-rs/canvas` render page 1 to the same `thumb_256`, `thumb_512`, `preview_1440` WebP derivatives (sharp from the canvas buffer); `width`/`height` from the page box; `page_count` stored on `blob` (new nullable column). Encrypted or broken PDFs → `processing_status = failed` with an error code; the document still opens and downloads. Rendering runs behind a `PdfRenderer` interface with a page/size cap and a timeout.

### Rights (`libs/shared/permissions`, `authentication.md` updated)

- Read: as assets today (private only to the owner; viewers read family documents).
- Make a document / Move to photos, visibility, delete: the asset owner (as today; admins' existing trash rights unchanged).
- Edit title, date, tags, people: **any role with `asset:create` (member+)** on a family document; only the owner on a private one (owner's decision). Audit `document.update { fields }`.
- People: create and rename with `asset:create`; delete with `asset:manage` (owner/admin), which removes the links. Audits `person.create|rename|delete`.

### Tag and person visibility

- Tag suggestions and the Documents tag filter list only tags attached to live assets the caller sees. A private document's tags are never listed to others.
- Person names are family data created on purpose and listed to every member (People page, pickers); which documents link to a person is filtered like everything else.

### API (all under `/api/v1`, `operationId`s, `openapi.ts` schemas, codes not text)

- `GET /documents?cursor&tag&person&q` — page of `DocumentSummary { id, title, date, tags[], people[], visibility, mine, status, pageCount, mime, createdAt }`, newest first (`created_at desc, id desc`); `q` matches title, tag and person names with `ilike` (pg_trgm index later in A8b).
- `GET /documents/:id` — summary + `canEdit`, `canChangeVisibility`, `canDelete`, `originalName`, `size`.
- `PATCH /documents/:id` `{ title?, date?, tagNames?, personIds? }` — tags by name (created on the fly, case-insensitive match); `404 DOCUMENT_NOT_FOUND`, `403 FORBIDDEN`, `400 INVALID_INPUT { field }`.
- `GET /documents/tags` — tags the caller sees with counts.
- `GET /people`, `POST /people { name }`, `PATCH /people/:id { name }`, `DELETE /people/:id`.
- `POST /assets/kind` (above). Previews, original download, visibility and trash routes are reused as they are (`/assets/:id/thumb|preview|original`, `POST /assets/visibility`, trash).
- Trash lists documents too (A6a deferred this): the trash query takes `kind in ('photo','video','document')`, and the trash tile shows the page preview or a format icon.

### Web (`libs/web/features/documents`, layers data-access / feature / ui)

- Header: **Photos | Albums | Documents**. Routes `/documents`, `/documents/:id`, `/people` (inside the documents feature in A8a; moves to `people` when photos get people).
- **Shared upload (Claude's call, amended while planning):** features may not import each other (Sheriff). `web-core` already has `UploadHub`, through which the gallery hands dropped files to the upload queue, so Documents calls `UploadHub.enqueue(files, { kind: 'document' })` and the queue stays in `feature-upload`; an item carries `kind`.
- **Cross-feature refresh (Claude's call):** after a conversion each feature reloads itself — the gallery removes or re-adds the tile locally and Documents fetches on entry; no shared store.
- `/documents`: Upload button (sends `kind: 'document'`, accepts PDF and images), filter chips for tags and people, a search field over title/tag/person, a responsive grid of `DocumentCard` (first-page thumbnail or format icon, title, tags and people in a caption line, lock for private). Empty state with an upload call.
- `/documents/:id`: the page preview (large), metadata panel with inline edit (Signal Forms): title, date (Material datepicker, `Intl` format), tags (chips with autocomplete), people (chips with autocomplete and "+ Add person"); actions Download, Open PDF (new tab, presigned original, inline), Show to family / Make private, Move to photos, Delete (to trash, with Undo). Processing / failed states show a format icon and a note.
- Gallery: **Make a document** in the viewer's More actions and in the selection bar's More menu (owner's photos only), with Undo.
- `DocumentsStore` (SignalStore, provided on the lazy route); `httpResource` for the document page and People.
- Translations `i18n/documents/en.json` and `ru.json`; ICU plurals for counts.
- `DocumentCard` design doc updated (no expiry row; tags line).

### Docs updated in the same change

`docs/architecture/backend.md` (tables, routes, sync note), `authentication.md` (rights), `frontend.md` (routes), `docs/design/components/DocumentCard/README.md`, the roadmap (A8 split into A8a/A8b, tags replace types), `CLAUDE.md` if a new rule appears.

## Tests

- API (Vitest, real Postgres/Garage): PDF upload → document with preview derivatives (fixture PDFs: text PDF, scanned PDF, encrypted PDF); image upload with `kind: 'document'`; video refused as document; kind conversion rights and all-or-none; edit rights (member on family doc, viewer refused, non-owner on private refused); tag visibility (a private document's tag not listed to another member); person CRUD rights; another family's documents/people/tags inaccessible; audits written; trash lists documents; timeline unaffected.
- Web (Vitest): DocumentsStore, filters, document edit form, Make a document in selection bar/viewer.
- Playwright (en + ru): upload a PDF in Documents, see its preview, set title, tag and a new person, find it by the tag filter; make a photo a document from the timeline and see it move.

## Verification

- `pnpm lint && pnpm typecheck && pnpm test`, `pnpm openapi && pnpm api-client:build` committed, `pnpm e2e`.
- Run API + worker + web locally, upload a real scanned PDF and a phone photo; screenshots of `/documents`, `/documents/:id`, `/people` at 1440 and 375 px, empty / loading / failed / long title / dialogs and autocomplete overlays, per CLAUDE.md UI verification.

## After approval

1. Branch `feat/documents` from `main`; save this design as `docs/superpowers/specs/2026-12-18-documents-design.md` and commit it by path (`docs: A8a documents design`).
2. Invoke `superpowers:writing-plans` for the plan in `docs/superpowers/plans/`, then the usual flow (native TDD, Opus review, PR, merge only on «смержи»).

## Left to the builder

Pagination size, exact WebP sizes for tall pages, the page cap/timeout values, icon choice for PDF vs image, file layout inside the feature.
