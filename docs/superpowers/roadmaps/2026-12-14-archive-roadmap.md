# Archive roadmap

December 14, 2026. Status: approved by the owner (December 14, 2026).

The Better Auth roadmap (`2026-11-23-better-auth-roadmap.md`) is done through step 7a. Sign-in, invitations, members, roles, RLS and CI work, but the archive itself does not exist yet: the `assets`, `albums`, `documents`, `search`, `audit` and `jobs` modules and the `gallery`, `upload`, `trash` web features are empty, and there are no `blob`, `asset` or `audit_event` tables.

**Goal: the family starts using the archive as early as possible.** The owner decided what has to exist before launch: photo upload, a timeline with previews, a full-screen viewer and video. Everything else (trash, privacy, albums, documents) comes after launch, in an order adjusted to the family's feedback.

Each step gets its own design, plan, branch and PR, and ends with something that runs and is tested. The architecture is fixed in `docs/architecture/backend.md` and `frontend.md`; each step's design settles the details.

## Steps

| # | Step | Depends on | Done when |
| --- | --- | --- | --- |
| A1 | Archive core (API) | 7a | A file is uploaded through the API (single PUT and multipart) into Garage; pg-boss queues a verification job that re-hashes it; an `asset` and `blob` exist under RLS, and the upload writes an `audit_event` |
| A2 | Worker processing | A1 | After verification, the worker extracts metadata and builds previews; `/assets/:id/thumb` redirects to them |
| A3 | Web upload and timeline | A2 | In the browser, a member drops photos, watches the upload queue, and sees them in the timeline in en and ru |
| A4 | Viewer and video | A3 | Full-screen viewer, original download, videos transcoded and playable |
| A5 | Deployment and launch | A4 | The archive runs on the chosen server with backups, 7b is closed, and the first family is created there |
| A6a | Trash | A4 | Delete (timeline selection, viewer) with undo, restore within 30 days, delete forever and empty for admins, a nightly purge with tombstones |
| A6b | Private and family | A6a | The private / family toggle; private assets visible only to their owner |
| A6c | Member lifecycle | A6b | Working "Change role" and "Remove member"; a leaving member's private files deleted after 30 days |
| A7 | Albums | A5 | Albums with covers; photos added and removed |
| A8a | Documents, people, tags | A5 | Documents with a title, date, tags and people; PDF previews; Documents and People pages; Make a document / Move to photos |
| A8a+ | Documents polish | A8a | PDFs go to Documents from any upload, skipped files explained, Show to family kept, viewer Undo stays put, a Tags page that renames and merges tags |
| A8b | OCR and full-text search | A8a+ | Text from PDFs and scans (rus+eng), per page; the Documents search finds words inside, with a marked fragment and its page |
| A8c | Turning pictures | A8b | A photo or a scanned paper that lies the wrong way is turned, for everyone and everywhere it is shown; the uploaded file stays and can be downloaded |
| A8d | Documents of several pages | A8c | Pictures are joined into one document, which downloads as one PDF with each on its own sheet; its pages are turned, moved, added and taken out |
| A9 | Native sync | A6a | `/sync` with cursor and tombstones, batch hash check |
| A10a | ZIP downloads | A8b | Chosen photos or a whole album download as a ZIP, originals or JPEG for printing, built by the worker; Settings → Downloads lists them |
| A10b | Archive export | A10a | A member's whole archive ("all mine") with metadata sidecars, split into parts, announced by email; a removed or leaving member downloads their private files from the email |
| A11a | Timeline: the whole archive | A3 | A year and month scale jumps anywhere in the archive; only the tiles near the screen are rendered, so tens of thousands of photos scroll smoothly |
| A11b | Timeline: selection and keyboard | A11a | Shift+click ranges, a whole month at once and arrow keys between tiles; the same in albums and the trash |
| A11c | Timeline: filters | A11a | Mine, private, recently uploaded, photos or videos; the scale, the month counts and the viewer's paging follow the filter |
| A11d | Favorites | A11c | A personal star on tiles and in the viewer, and a view of one's favorites |
| A11g | Photos: descriptions and tags | A11c, A8a | A photo is described and tagged in the viewer, many are tagged at once, and the photos page is filtered by tag |
| A11e | Photo search | A11g | A field on the photos page: words of descriptions, tags, people's names and album titles leave the photos they fit |
| A11f | Timeline: overview by year and month | A11a | One tile per year or month, as in iOS Photos; opening it goes to that part of the timeline |
| A11h | Photo map | A11c, A11e | A map shows where photos were taken and opens the photos of a place; photos have the names of places and are found by them |
| A11i | A place by hand | A11h | A photo without a place gets one, or a wrong one is corrected |
| A12 | A personal archive | A11d | While a family has one member, nothing in the interface speaks of private and family: it looks like one person's archive |
| A13 | People: cards with contacts | A12 | One list of people with names, dates, contacts and a note; every member has a card; People is a section of its own |
| A14 | Family tree | A13 | Kinship between people and a way to look at it |
| A15 | Faces on photos | A13 | The archive finds faces and groups the ones that look alike, a group is named once, and photos are found by the people on them |
| A16 | Albums for friends by a link | A7, A10a | A friend without an account opens a link, sees one album and downloads its originals; the family sees the mark, and the link is replaced or closed at any time |
| A17 | Simpler rights | A6b, A7, A16 | A family album looks the same to the whole family, and a viewer hides and deletes what is their own |

A1–A5 come before launch, in that order. A6–A9 come after launch; A6 goes first unless the family's feedback says otherwise. A5 waits for the home NAS (its design is written, not yet approved), so A6a went ahead of it on 2026-12-15; A6 was split into A6a, A6b and A6c.

## Before launch

### A1. Archive core (API)

- Migrations for `blob`, `asset`, `photo_meta`, `audit_event`, `tombstone`; each calls `enable_family_rls` and grants to `swarm_keeper_app`. All work on them goes through `FamilyDb.run`.
- `BlobStorage` interface: S3-compatible implementation (Garage in dev), filesystem implementation for tests. Keys per `backend.md` section 2.
- Upload protocol (`backend.md` section 3): init with size, MIME and SHA-256 → "already exists" (considering only the user's own assets and the family's shared assets) or a presigned PUT / multipart upload → `complete` verifies the object and creates the `asset`. Bytes duplicating someone else's private file are linked to the existing `blob` after `complete`, never revealed.
- Uploads write an `audit_event` in the same transaction.
- The security tests "a viewer can't upload" and "another family's data is inaccessible" move from the placeholder endpoint to the real upload routes and tables.
- **Decided (Claude's call):** multipart is part of A1, because video before launch needs large files.
- **Decided (Claude's call):** until A6 every upload gets `visibility = family` and there is no delete. Nothing can be lost by mistake, but an unwanted upload can only be removed by the operator by hand.
- **Decided (owner):** the server re-hashes every upload in a background job before deduplicating, so pg-boss arrives in A1 (`docs/superpowers/specs/2026-12-14-archive-core-design.md`).

### A2. Worker processing

- pg-boss already runs since A1 (verification and cleanup jobs); A2 adds processing jobs queued when verification creates an asset. The worker runs jobs inside `FamilyDb.run` with the context from the job.
- exiftool for metadata (`taken_at_local` and `taken_at_offset` stored separately), sharp for `thumb_256`, `thumb_512`, `preview_1440` in WebP, HEIC conversion. Derivatives are computed once per `blob`; jobs are idempotent; failures show in the asset status.
- `GET /api/v1/assets/:id/thumb?size=256|512` and `/preview`: permission check, 302 to a short-lived presigned URL.
- **Settled in the design** (`docs/superpowers/specs/2026-12-14-worker-processing-design.md`): exiftool comes from `exiftool-vendored` on the system perl; HEIC is decoded by libheif compiled to WebAssembly (`libheif-js`), behind a `HeifDecoder` interface; camera RAW previews come from the embedded JPEG; videos get metadata only until A4. Uploads gain an optional `fileModifiedAt`, the fallback date for files with no capture time.

### A3. Web upload and timeline

- OpenAPI spec built from Nest and `libs/web/api-client` generated from it (not set up yet); `oasdiff` in CI.
- Upload feature: drag-and-drop and file picker, SHA-256 in the browser, the upload queue as an RxJS stream with `UploadItem`, resuming multipart parts.
- Gallery feature: the timeline grouped by month with `PhotoTile`, `GET /api/v1/timeline/summary` for the year scrubber, paging.
- Playwright: upload and see it in the timeline, in en and ru.
- **Settled:** justified rows (mockups in `docs/design/mockups/gallery/timeline.html` and `upload/queue.html`).
- **Deferred:** resuming uploads after the tab closes (IndexedDB), pausing, virtual scrolling of the timeline, the year scrubber.

### A4. Viewer and video

- Full-screen viewer with keyboard and swipe navigation, original download.
- `video_720` transcoded with ffmpeg in the worker; playback through a presigned URL or an API proxy with Range support.
- **Settled** (`docs/superpowers/specs/2026-12-15-viewer-video-design.md`): video plays from a 302 to a presigned URL (6 h; S3 serves byte ranges), not a Range proxy. The viewer is a child route over the timeline with an information panel and neighbours from the server; ffmpeg comes from `ffmpeg-static`; a poster is made at once and the 720p rendition by a separate job, one at a time per worker.
- **Zoom** came on 2026-12-30 (design `docs/superpowers/specs/2026-12-30-viewer-zoom-design.md`, plan `docs/superpowers/plans/2026-12-30-viewer-zoom.md`): with a mouse, a trackpad, the keyboard or fingers, to the detail of the original, which loads with the first zoom. HEIC outside Safari and RAW are enlarged from the preview only.
- **Deferred:** slideshow, map and GPS in the panel, metadata editing, delete from the viewer (A6), several renditions or HLS, hardware encoding, playing originals without the rendition, tone mapping for HDR (HLG/PQ) phone video, which the 8-bit rendition shows washed out.

### A5. Deployment and launch

- Choose the deployment stack (an open question since the start; decided in this step's design).
- Production configuration: environment variables, the email provider (still open in `CLAUDE.md`), S3 provider, TLS.
- Backups: PostgreSQL via pgBackRest, the bucket replicated to another provider, a tested restore.
- Step 7b of the Better Auth roadmap: a second rate-limit layer for `/api/auth/*` in the proxy (overwriting `x-forwarded-for`), `/.well-known/*` for native passkeys.
- Launch checklist: `pnpm db:roles`, migrations, operator account, `family:create`, the first owner signs up.
- The worker host needs perl (exiftool) and room in its temporary directory for the largest video being transcoded (original plus rendition); `FFMPEG_PATH` can point at a system ffmpeg instead of `ffmpeg-static`. Decide whether to keep the WebAssembly HEIC decoder or swap in a native libheif behind `HeifDecoder` (A2): native is several times faster on a large import.
- **For the second half, A5b (access from the internet):** links to albums (A16) open without signing in, and the secret is in the address. So the proxy's rate limit covers `/api/v1/links/*` beside `/api/auth/*`, and its log keeps neither the path of `/s/*` and `/api/v1/links/*` nor a `Referer` with one of them (the page's own files are asked for with it). A ZIP of a shared album that a newer one has taken the place of stays in storage for a day or more, so an album that is changed and downloaded often can fill the disk: watch it, or shorten their life. Until A5b links work in the home network only.

## After launch

### A6. Trash, privacy, member lifecycle

Split into three steps, each with its own design.

#### A6a. Trash

- **Settled** (design `docs/superpowers/specs/2026-12-15-trash-design.md`): soft delete with `deleted_at` and `deleted_by`; a selection in the timeline (ring, long press, Esc) and Delete in the viewer, both with Undo; the Trash screen with days left, Restore, and Delete forever and Empty trash for `archive:purge-trash`, both reaching only what the caller sees there; one purge for every permanent delete (tombstones, `asset.purge` audit, unreferenced blobs and every derivative object, `video_720.mp4` included, through `orphan_object`); the nightly `trash.purge` after 30 days; a re-upload replaces the uploader's trashed copy.
- **Deferred:** Shift+click ranges, a per-family purge schedule. (The trash lists documents since A8a.)

#### A6b. Private and family

- **Settled** (design `docs/superpowers/specs/2026-12-16-private-family-design.md`): uploads are private until their owner shows them to the family; older assets stayed family; only the owner changes visibility (`POST /assets/visibility`, all or none, `asset.visibility` audit); a lock on private tiles; Show to family / Make private in the viewer and the timeline selection; Show to family in the end-of-upload message and the upload page; Undo after every change.
- **Deferred:** filters (last import, my private files), choosing visibility before an upload, per-device rules for the native app's sync.

#### A6c. Member lifecycle

- "Change role" and "Remove member" replace the stubs on `/family/members`; a leaving member's private files are deleted after 30 days.
- The deferred 6b minors (sessions list after 2FA changes, empty IP, resend dropping `uiSize`, `TOTP_ALREADY_ENABLED`, backup-code download) are fixed here, since this step reworks the same screens.
- **Settled** (design `docs/superpowers/specs/2026-12-16-member-lifecycle-design.md`):
  - change role, remove a member and leave a family through our own routes, each one transaction with its audit event; Better Auth's member routes are closed;
  - a leaving member's private files go to a hidden trash and are erased after 30 days, and come back if the person is invited again (with a nightly safety net);
  - an email names the erase date;
  - Settings with Appearance (language and size), Security and Family tabs.
- **Deferred:**
  - **downloading a removed or leaving member's private files from the email, without rejoining.** The owner requires it; it is built with the archive export;
  - deleting an account ("former member").

#### A6d. Settings: profile and family tab

- Design `docs/superpowers/specs/2026-12-16-settings-profile-design.md`.
- Settings tabs move into the app: Profile (name, birthday), Appearance, Security, Family. The members page moves into the Family tab, which every member sees; invitations and actions stay with owners and admins. Owners and admins rename the family, with an audit event.
- **Deferred:** an avatar; changing your email; birthdays and ages for people in photos (a later step, separate from accounts).

### A7. Albums

- Design `docs/superpowers/specs/2026-12-17-albums-design.md`, plan `docs/superpowers/plans/2026-12-17-albums.md`. Went ahead of A5 on 2026-12-17, like A6.
- `album` and `album_asset` under family RLS. An album is the family's or private to its author (admins and owners don't see private ones); family → private is refused once others added photos. Anyone who uploads adds their own and the family's photos; adding their own private ones to a family album asks first. The cover is automatic (first added photo the caller sees) or chosen with Make cover. Albums list, album page, the viewer paging inside an album, Add to album from the timeline and the viewer, and Photos | Albums in the header. A leaving member's private albums are hidden and erased after 30 days with their files, and come back if they return.
- **Deferred:** manual order inside an album, sharing an album outside the family (done in A16), album descriptions and dates, adding from the upload page, Shift+click ranges.

### A8. Documents and search

Split into A8a and A8b. Went ahead of A5 on 2026-12-18, like A6 and A7.

#### A8a. Documents, people, tags

- Design `docs/superpowers/specs/2026-12-18-documents-design.md`, plan `docs/superpowers/plans/2026-12-18-documents.md`.
- A document is an asset with `kind = 'document'` and a `document_meta` row (title, optional date). **Tags replace the fixed list of types** (the owner's call): free text, matched case-insensitively per family, generic on any asset; a tag is listed only while it is on a live document the caller sees. People are a family list of names, not accounts.
- PDFs upload as documents; images do when uploaded in Documents; the owner's photos become documents (and back) with Undo. The worker renders a PDF's first page with pdf.js on `@napi-rs/canvas` in a worker thread (no OS packages). Documents list with tag, person and text filters; document page with edit; People page; the trash lists documents.
- **Deferred:** tags on photos and a tag filter in the timeline; number, issuer, expiry and reminders (not needed); gluing several photos into one multi-page document (done in A8d); linking a person to an account, people on photos, a family tree; documents in albums; renaming or merging tags (done in A8a+).

#### A8a+. Documents polish

- Inserted before A8b on 2026-12-20 (the owner's call: polish what A8a built first). Design `docs/superpowers/specs/2026-12-20-documents-polish-design.md`, plan `docs/superpowers/plans/2026-12-20-documents-polish.md`.
- A PDF goes to Documents from any upload. Skipped files are explained where they were dropped. Show to family stays next to Details. Viewer Undo no longer navigates after the viewer has closed. A Tags page renames and merges tags on the documents the caller sees.

#### Namesakes (done)

- Decided on 2026-12-20: a family's people have unique names in any case; namesakes differ by how their name is written (a patronymic, a year). Real distinguishing attributes come with the link to `user`, contacts and the family tree. A taken name is `409 PERSON_NAME_TAKEN`; no merging of people. Design `docs/superpowers/specs/2026-12-20-person-namesakes-design.md`, plan `docs/superpowers/plans/2026-12-20-person-namesakes.md`.

#### A8b. OCR and full-text search

- Design `docs/superpowers/specs/2026-12-21-text-search-design.md`, plan `docs/superpowers/plans/2026-12-21-text-search.md`.
- **Settled:** text per page on the blob (`blob_page_text`, one `russian` tsvector that also stems English), read by a job of its own (`asset.extract-text`, one at a time): the pdf.js text layer, `tesseract.js` (rus+eng, WebAssembly, language data from npm) for pages without one and for image documents, at most 100 pages. Asked for when a document's bytes are processed, on a document upload of processed bytes and on Make a document; a nightly safety net (and one run at worker start) backfills older documents and gives up after 3 days. The Documents search field also searches the text: every word somewhere, stop words dropped, the last word a prefix, metadata matches first; a card shows a fragment with the words marked and the page (the owner's pick over an own viewer), and a PDF's fragment opens the PDF at that page. The document page tells whether the text was read.
- **Deferred:** an own pdf.js viewer with highlights on the page (word boxes from OCR); showing or copying the text; a global `/search`; fuzzy matching of OCR errors; handwriting and pre-1918 spelling (tesseract reads them poorly); orientation detection for sideways scans.

#### A8c. Turning pictures

- Asked for by the owner on 2026-12-31: one side of an ID card, photographed with a phone, lay the wrong way. Design `docs/superpowers/specs/2026-12-31-turn-pictures-design.md`, plan `docs/superpowers/plans/2026-12-31-turn-pictures.md`.
- **Settled:** 90° steps, in the viewer and on a document's page, by whoever may describe the file. The archive keeps the list of corrections and a finished corrected copy (the owner's pick), so other corrections can follow; the copy is always made from the uploaded file, which Download original file gives. Faces keep their names, and a document's text is read again. A full turn brings the uploaded file back. An update needs `pnpm db:migrate`.
- **Deferred:** joining two photos into one document (done in A8d); turning PDFs, videos and a whole selection; cropping and free angles; guessing which way is up; turned pictures in the archive export.

#### A8d. Documents of several pages

- Asked for by the owner on 2026-12-31: the two sides of an ID card are one document. Design `docs/superpowers/specs/2026-12-31-document-pages-design.md`, plan `docs/superpowers/plans/2026-12-31-document-pages.md`.
- **Settled:** pages are stapled, not melted together (the owner's pick): each stays the uploaded picture, and the document's PDF, a sheet for each, is made again after every change. Joining is in Photos, adding on the document's page, both for the owner only; a document can be taken apart. The search finds words on any page. The archive export has the uploaded pictures in a folder of the document's. An update needs `pnpm db:migrate`.
- **Deferred:** PDFs as pages and splitting a PDF; cropping; both sides on one sheet; joining documents that already have pages; dragging pages; joining from the open photo.

#### A10a. ZIP downloads

- Design `docs/superpowers/specs/2026-12-21-download-zip-design.md`, plan `docs/superpowers/plans/2026-12-21-download-zip.md`.
- **Settled:** each member downloads only what they see (viewers too). A selection (up to 5000 items and 50 GiB) or a whole album's photos and videos; Originals, or JPEG for printing (HEIC and RAW converted, metadata copied, videos as they are; a file that cannot be converted stays original and is counted). The worker builds a stored ZIP into storage (`exports/<family>/<id>-<attempt>.zip`), two lanes by size, at most 3 being prepared per member; entry names are the original names made safe and unique, entry times the photo's own; files that went private or to the trash since the request are left out and counted. The ZIP is kept 7 days; a member who leaves or is removed loses theirs. The web asks Originals or JPEG, follows the export with a progress note and starts the download when ready; Settings → Downloads lists, cancels and deletes them.
- **Deferred to A10b:** the whole archive and "all mine", metadata sidecars, splitting into parts, the email, and the removed or leaving member's download from the email. Also deferred: a ZIP download from the Documents pages.

#### A10b. Archive export

- Went ahead of A5 on 2026-12-22: the home NAS is not there yet. Design `docs/superpowers/specs/2026-12-22-archive-export-design.md`, plan `docs/superpowers/plans/2026-12-22-archive-export.md`.
- **Settled:** everything of one's own for every member, the family archive for owners and admins (other members' private files never included), originals by year with a JSON sidecar each, in ZIP parts of at most 10 GiB or 5000 files that unpack together. One being prepared per person; an email when ready; parts kept 7 days. Someone who left or was removed downloads their private files from the link in the email, signed in, without rejoining, until the files are erased. This closes what A6c left open.

### A9. Native sync

- `GET /api/v1/sync?cursor=…` over the synced tables, tombstones, and "which of these hashes don't you have?" for auto-upload.

### A11. The photos page

- Order agreed with the owner on 2026-12-24. Six steps, and since 2026-12-28 three more (A11g, A11h, A11i), each with its own design, plan and branch. A11a goes first because it changes how the timeline loads and renders photos, which the others build on. A11b and A11c can swap; favorites reuse the filters; search goes after them. A11f was added by the owner the same day, for later; its place in the order is open.
- Picks up what earlier steps deferred: virtual scrolling and the year scrubber (A3), Shift+click ranges (A6a, A7), filters (A6b), and possibly tags and people on photos (A8a).

#### A11a. The whole archive

- **Settled** (design `docs/superpowers/specs/2026-12-24-timeline-whole-archive-design.md`, plan `docs/superpowers/plans/2026-12-24-timeline-whole-archive.md`): the timeline loads by month and renders only what is near the screen; a scale of years and months stands in for the scrollbar, and is a handle on phones; closing the viewer goes to the photo shown last. `pnpm db:demo` makes a synthetic archive to try it on.
- **Deferred:** the overview with one tile per year or month (A11f); the same rendering for albums and the trash, which keep loading by pages; unloading months left far behind.

#### A11b. Selection and keyboard

- **Settled** (design `docs/superpowers/specs/2026-12-25-timeline-selection-design.md`, plan `docs/superpowers/plans/2026-12-25-timeline-selection.md`): Shift+click ranges over months that are not loaded yet, a ring that selects a whole month (a day in the trash), Select all in an album, and the arrow keys, Space, Enter and Delete on tiles, in the timeline, albums and the trash.
- **Deferred:** selecting by dragging over tiles; selecting the whole archive at once.

#### A11c. Filters

- **Settled** (design `docs/superpowers/specs/2026-12-25-timeline-filters-design.md`, plan `docs/superpowers/plans/2026-12-25-timeline-filters.md`): a Filter button on the photos page with Mine or Private, uploaded in the last 24 hours, 7 or 30 days, and photos or videos; the conditions that are on show under the heading and in the address. The server filters, so the counts, the scale and the viewer's arrows agree. The conditions are described in one place for favorites, people and tags to join.
- **Deferred:** "new to me" (an old photo shown to the family today is not recent); telling one import from another; filters in albums, documents and the trash.

#### A11d. Favorites

- **Settled** (design `docs/superpowers/specs/2026-12-25-favorites-design.md`, plan `docs/superpowers/plans/2026-12-25-favorites.md`): a personal star, pressed on the tile under a mouse, in the viewer, with F, or for a selection; on a touch screen the tile only shows it. Favorites are looked at through a condition of the filter, not on a page of their own. Marks taken off are kept as rows for the native app's sync (A9).
- **Deferred:** favorites of documents and albums; a filter in albums; favorites in the archive export.

#### A11g. Descriptions and tags

- Added by the owner on 2026-12-28, to go before the search (A11e), which needs words to look through.
- **Settled** (design `docs/superpowers/specs/2026-12-28-photo-tags-design.md`, plan `docs/superpowers/plans/2026-12-28-photo-tags.md`): a photo or video has one description the family shares, written in the viewer; tags are put on there or on a whole selection, with an exact Undo; the photos page is filtered by one or several tags; photos and documents share one set of tags, tidied up on `/tags`. Rights are those of documents.
- **Deferred:** descriptions and keywords already inside files, and a second upload of photos described again in Lightroom (see A15); a mode for going through photos one after another with the field open; tags as a filter in albums and the trash.

#### A11e. Photo search

- **Settled** (design `docs/superpowers/specs/2026-12-28-photo-search-design.md`, plan `docs/superpowers/plans/2026-12-28-photo-search.md`): a field on the photos page that works like the filter and together with it, on All photos, Years and Months. Every word must be found, each anywhere: in the description, a tag, a person on the photo or an album (the owner's idea). Words are found in their other forms and by their beginning, names only as written. Somebody else's private album finds nothing.
- **Deferred:** suggestions while typing; showing why a photo was found; forgiving typos; dates in words (the owner: not needed for now); places came with A11h; a search in an album or the trash. Documents keep their own search.

#### A11f. Overview by year and month

- **Settled** (design `docs/superpowers/specs/2026-12-25-timeline-overview-design.md`, plan `docs/superpowers/plans/2026-12-25-timeline-overview.md`): the photos page has Years and Months beside All photos, a tile with a cover for every period; a year leads to its months, a month to its photos, and Back returns to the place left. The server picks the covers when the page opens: favorites first, then photos from a camera, from the busiest day. The filter holds on every level.
- **Deferred:** picking a cover by hand (a star does it); selecting or downloading a whole year from its tile; an overview in albums.

#### A11h. Photo map

- Added by the owner on 2026-12-28: nearly all new photos come from a phone and have coordinates.
- **Settled** (design `docs/superpowers/specs/2026-12-28-photo-map-design.md`, plan `docs/superpowers/plans/2026-12-28-photo-map.md`): Map beside Years, Months and All photos, with circles that open the photos of a place in a panel; the search and the filter hold there. Information names the place, and the search finds photos by it in both languages. The map and the names are on our own server, and the page asks nobody else for anything. The real archive takes the map down to streets (18 GB), development a rough one.
- **Deferred:** names of one's own for places; a map in albums; a finer map (levels 13 to 15) if the streets turn out not to be enough.

#### A11i. A place by hand

- **Settled** (design `docs/superpowers/specs/2026-12-30-place-by-hand-design.md`, plan `docs/superpowers/plans/2026-12-30-place-by-hand.md`): one photo or a selection gets a place by a town's name or a point on the map, and is then like any other on the map, in the search, the filters and the export. Places of photos taken on the same day are suggested and taken by a press. A place given by hand wins over the file's, can be taken back, and every change has an exact Undo. After the update `pnpm places:load` has to be run once more.
- **Deferred:** names of one's own for places; saying that a photo has no place when its file has one; writing coordinates into files.

### A12. A personal archive

- **Settled** (design `docs/superpowers/specs/2026-12-25-personal-archive-design.md`, plan `docs/superpowers/plans/2026-12-25-personal-archive.md`): while the active family has one member, everything about private and family goes from the interface, and new albums are private. Someone who is in several families keeps the switcher. Relatives are invited from the user menu, and a pending invitation changes nothing. When somebody joins, everything comes back by itself and the person who was alone is told once. What the family already sees is said in the invitation dialog, with a button that makes it private.
- **For new features:** ask `AuthService.personal` before saying anything of private or family.

### A13. People: cards with contacts

- Added by the owner on 2026-12-26, to go before faces.
- **Settled** (design `docs/superpowers/specs/2026-12-26-people-cards-design.md`, plan `docs/superpowers/plans/2026-12-26-people-cards.md`): one list of people with names, partial dates, contacts and a note, which the family keeps together and sees whole; every member has a card, picked in the invitation or made on joining; the birthday moved from the account to the card; People is a section of its own, searched by name or phone.
- **Left for later:** `.vcf` import and export; cards in the archive export; limiting who sees or edits a card or a field; birthday reminders.

### A14. Family tree

- Kinship between the people of A13, and a way to look at it. To be settled in its design. People without kin (the family doctor) are not in it.

### A15. Faces on photos

- **Settled** (design `docs/superpowers/specs/2026-12-26-faces-design.md`, plan `docs/superpowers/plans/2026-12-26-faces.md`): the worker finds faces on every photo and puts similar ones together; nobody gets a name without a person's confirmation. New faces, opened from People, is where groups are confirmed, named or deleted. The viewer shows who is on a photo and takes corrections and faces marked by hand; cards have a face and their photos; the photos page is filtered by one or several people. Viewers name too. What anyone sees depends only on the photos they see. The model (InsightFace `buffalo_l`) is licensed for non-commercial research only.
- **Left for later:** how careful the grouping is gets tuned on real photos once the archive runs; replacing the model if the project stops being personal.
- **Left for later (the owner, 2026-12-26):** taking the faces and names already marked in Lightroom from a photo's metadata (XMP face regions, in the file or in an `.xmp` beside a RAW). A piece of work of its own, possibly after this step.
  - The same work takes the descriptions and keywords in files (A11g, the owner, 2026-12-28), and settles what a second upload of a photo described again does. Agreed: what was written in the archive comes first. A description from the file fills only an empty one, and keywords join the tags already there, except the names of people. The stored originals can be read again, so nothing has to be uploaded anew.

### A16. Albums for friends by a link

- Wanted by the owner for showing trips and celebrations to friends who have no account. Deferred in A7.
- **Settled** (design `docs/superpowers/specs/2027-01-01-album-links-design.md`, plan `docs/superpowers/plans/2027-01-01-album-links.md`): one link per album, without an expiry date, which whoever may rename the album opens, replaces and closes, and its author can always close. Friends get a page of their own with a viewer and download originals, one by one or as one ZIP that they all share. Of a family album they see what the whole family sees, of a private one its author's own photos. Everybody who sees the album sees that it is open.
- **Works from outside the home network only after A5b.**
- **Left for later:** several links or a link per friend, an expiry date, a password, settings of the cover, links to a single photo or a selection.

### A17. Simpler rights

- Wanted by the owner, who found the rights tangled.
- **Settled** (design `docs/superpowers/specs/2027-01-01-simpler-rights-design.md`, plan `docs/superpowers/plans/2027-01-01-simpler-rights.md`): two rules. A family album holds only what the family sees, so a photo made private leaves the family albums, and a private one is added only by being shown to the family. What is one's own is one's own whatever the role, so a viewer hides, describes and deletes what they once brought.

## Carried items

The deferred minors of the Better Auth steps (listed in their designs and PRs) go into whichever step touches their code. Those of steps 4 and 7a that touch deployment (SMTP timeouts, the role-check window at start-up) go into A5.
