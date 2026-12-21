# A10a. Download photos and albums as a ZIP — design

December 21, 2026. Status: draft. First half of the archive export (A10), a new step of `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`, taken while A5 waits for the NAS.

## Context and why

The owner wants everything in the archive to be retrievable. `backend.md` (section 7, "Open export format") requires it: originals plus metadata sidecars, so the archive outlives the app. The owner named the uses: picking photos or a whole album **to send to a print shop or to upload to another cloud**, each member taking **their own** files, the owner taking the whole archive, and a removed member taking their private files from the removal email (required since A6c, `docs/superpowers/specs/2026-12-16-member-lifecycle-design.md`).

Owner decisions so far:

- Every member exports their own files; admins and owners export the family's archive (`archive:export`, already in `libs/shared/permissions`, unused). A removed member takes their private files from the email. **These are A10b, the next step.**
- **This step (A10a):** download a selection of photos, or a whole album, as one ZIP.
- The person picks **Originals** or **JPEG**. iPhone photos are HEIC, which many print shops and some clouds do not take.
- The ZIP is built **in the background by the worker** (approach B below), not streamed by the API. A10b builds on the same machinery.

Today a single original downloads from the viewer and the document page (`GET /assets/:id/original`, a 302 to a presigned URL). Nothing downloads several files at once.

## Goals

- In the timeline and on an album page, the selection bar gets **Download**. The album page's menu gets **Download album** (every item of the album the caller sees).
- A dialog asks **Originals** or **JPEG (for printing)** and shows what will be packed, e.g. "120 items · 1.4 GB", asked from the server (`POST /exports/estimate`), which also says before the person commits when the set is too large or empty.
- While the worker builds the ZIP, a progress note stays on screen: "Preparing the archive… 37 of 120", with Cancel. It survives moving between pages of the app. When the ZIP is ready, its download starts by itself.
- If the tab was closed or the person went elsewhere, the ZIP waits on a new **Downloads** tab in Settings: its name, what is in it, its size, its state, until when it is kept, and Download / Delete.
- Every role that can see photos can download them, the viewer role included.

## Non-goals

- The whole-archive export, "everything I uploaded", metadata sidecars, splitting into parts, emails, and the removed member's download: A10b.
- Downloading several documents at once (the documents list has no selection). A single document already downloads from its page.
- Converting videos or PDFs. Resizing photos for print.
- Resuming a build after Cancel.

## Anti-goals

- A ZIP must never contain a file the requester cannot see **when it is built**: another member's private file, a file made private after the request, a trashed file.
- Converting large HEIC files must not slow the API down (the HEIC decoder blocks its thread, see A2).
- JPEG mode must not lose the photo's date, place or camera: an export for another cloud that drops the capture date is a failure even if it downloads.
- A ZIP must not be readable by another member, including admins and owners of the same family.

## Approaches considered

1. **The API streams the ZIP on the fly.** The download starts at once and nothing is stored. But HEIC→JPEG would run in the API process and block it, an interrupted download starts over, and A10b needs a background build anyway. Rejected.
2. **The worker builds the ZIP into storage — chosen by the owner.** A short wait with visible progress; conversion runs where the HEIC code already runs; the finished ZIP is a stored object, so the browser downloads it straight from storage with resume; A10b reuses it.
3. **The browser builds the ZIP.** Browsers (except Safari) cannot decode HEIC, so JPEG mode is impossible. Rejected.

## Design

### What is packed

- **Selection:** the asset ids the person selected, in the timeline or in an album. Photos and videos; documents shown in the timeline are not selectable there today, so they do not occur.
- **Album:** every item of the album that the caller sees, taken when the request is made.
- The set is fixed at request time (the ids are stored with the export). At build time each id is checked again with the requester's rights (`visibleAssets` inside `FamilyDb.run` with the requester's context): what they no longer see, or what is in the trash, is skipped and counted. A requester who is no longer a member of the family gets a failed export.
- **Limits (builder's starting values, to be revisited in A10b):** at most 5,000 items and 50 GiB of originals per export; more answers `422 EXPORT_TOO_LARGE { maxItems, maxBytes }`. At most 3 exports waiting or being built per person; more answers `429 EXPORT_BUSY`.

### Originals and JPEG

- **Originals:** every file byte for byte.
- **JPEG:**
  - HEIC/HEIF is decoded (`HeifDecoder`, as for previews) and encoded as JPEG at full resolution, quality 92, upright.
  - Camera RAW gives its embedded JPEG, turned upright (the same path as `uprightSource`). A RAW with no embedded JPEG goes as the original.
  - Other image formats that are not JPEG or PNG (WebP, TIFF, GIF, …) are converted the same way through sharp.
  - JPEG and PNG, videos and PDFs go as they are.
  - **Metadata is kept:** the converted file gets the original's EXIF, GPS and XMP (exiftool copies the tags), with the orientation reset to normal since the pixels are already upright.
  - A file that fails conversion goes as its original; the export counts it ("3 files kept as originals").
- In the ZIP the converted file keeps its name with the extension changed to `.jpg`.

### The ZIP

- Flat, no folders. Entries ordered by `sort_at` (as in the timeline). Each entry is named after the asset's `original_name`; two equal names get " (2)", " (3)" before the extension. Names are cleaned of path separators and control characters.
- Each entry's modification time is the asset's `sort_at` (the capture time, else the file's own modification time, else the upload time — the timeline's order), so a file manager sorts the unpacked files by date. ZIP's DOS time cannot hold dates before 1980: such entries get 1980-01-01 there and their real time in the extended-timestamp field. No EXIF date is invented for a file that has none. *(Builder check; my call.)*
- Store without compression (photos and videos are already compressed); ZIP64 for archives over 4 GiB or 65,535 entries.
- The ZIP is streamed into storage (`BlobStorage.putStream`, multipart) while files are read from storage one at a time (`BlobStorage.read`); only a file being converted touches the worker's temporary directory.
- The ZIP's file name is the album's title for an album, otherwise `photos-YYYY-MM-DD.zip` (the request date). The download answers with `Content-Disposition: attachment` and that name, built by the existing `contentDisposition` helper (non-ASCII titles included).

### Data, API and jobs

- **Table `export`** (archive table: `family_id`, RLS): `id`, `family_id`, `user_id` (requester), `kind` (`selection` | `album`), `album_id` (nullable), `title` (album title at request time, nullable), `format` (`original` | `jpeg`), `asset_ids uuid[]`, `status` (`queued` | `building` | `ready` | `failed` | `cancelled`), `done`, `total`, `skipped`, `kept_original`, `size` (bytes of the ZIP), `error` (code), `created_at`, `ready_at`, `expires_at`, `updated_at`. The ZIP object key is derived from the id and the build attempt (`exports/<family>/<id>-<attempt>.zip`, held in `storage_key`; final-review ruling, so two overlapping attempts never share an object). Every query also filters on `user_id = ctx.userId`: an export is its requester's alone, whatever the role.
- **Routes** (all under `/api/v1`, `asset:read`, OpenAPI with `operationId`s):
  - `POST /exports/estimate` with the same body as `POST /exports` → `{ items, bytes }` of what the caller sees in the set, or the same `EXPORT_TOO_LARGE` / `EXPORT_EMPTY` errors. Creates nothing. *(Builder check; my call.)*
  - `POST /exports` `{ assetIds } | { albumId }`, `format` → `201 Export`. Checks visibility and the limits.
  - `GET /exports` → the caller's exports that have not expired, newest first.
  - `GET /exports/:id` → `Export` with `status`, `done`, `total`, `skipped`, `keptOriginal`, `size`, `expiresAt`. The web polls it while building.
  - `GET /exports/:id/file` → 302 to a presigned URL with `Content-Disposition: attachment`. `409 EXPORT_NOT_READY` until ready.
  - `DELETE /exports/:id` → cancels a queued or building export, or deletes a ready one with its ZIP.
  - Another member's export answers 404, like a missing one.
- **Jobs: two lanes.** One installation serves several families, so two print-shop photos must not wait hours behind someone's 5,000-item JPEG export. An export of at most 200 items and 2 GiB of originals goes to `export.build`; a larger one to `export.build-large`. Each queue runs one job at a time per worker (`retryLimit` 2, expiry 6 h), apart from the photo-processing queues, so exports never delay processing and at most two exports compete for memory. While an export waits in its queue the web says "Waiting in line…". *(Builder check; my call.)* The job updates `done` every few files. It stops between files when the export was cancelled, and aborts the partial upload. A source file purged during the build is skipped and counted.
- **Retention:** a ready ZIP is kept **7 days** (`expires_at`). The nightly cleanup deletes expired ZIPs and their rows, failed and cancelled rows after 7 days. Deleting a ZIP goes through `orphan_object` (as the trash purge does), so an object whose delete failed is retried and never lost track of. A member who leaves or is removed loses their exports: the same transaction deletes their rows and queues their objects in `orphan_object`. Exports are not synced, so they write no tombstones.
- **No audit event:** downloading is reading, like the single original download. (A10b revisits this for the whole-archive export.)

### Web

- **Selection bar** (`libs/web/features/gallery/src/ui/selection-bar`): a Download action (icon `download`) beside Add to album, in the timeline and on an album page. Today a viewer cannot select (`canSelect` needs `asset:delete`); selection opens to every role, and a viewer's bar has only Download.
- **Album page menu:** Download album.
- **Download dialog:** Originals / JPEG (for printing) as radio buttons with one line each explaining them, the item count and the total size of the originals; Download starts the export.
- **Progress:** an `ExportHub` in `libs/web/core` (like `UploadHub`) starts exports, polls each one every 2 s while it waits or builds, and shows a persistent snack bar "Waiting in line…", then "Preparing the archive… 37 of 120", with Cancel. When ready it starts the download by navigating to `/api/v1/exports/:id/file`, and the snack says "Archive ready" with a link to Downloads; skipped and kept-as-original counts are said there. It keeps polling across page changes; a reload forgets it (the Downloads tab still has the export).
- **Settings → Downloads** (`/settings/downloads`, a new tab, `feature-settings`): the caller's exports, newest first: name, "120 items · JPEG", size, state (preparing with progress / ready until a date / failed / cancelled), Download and Delete. Empty state when there are none.
- All text through Transloco (en and ru, ICU plurals); dates and sizes through `Intl`.

### Errors

- Codes: `EXPORT_TOO_LARGE`, `EXPORT_BUSY`, `EXPORT_NOT_READY`, `EXPORT_EMPTY` (nothing visible to pack), and on a failed export `error` = `NOT_A_MEMBER` | `STORAGE_FAILED` | `PROCESSING_FAILED`.
- A failed export says so in the snack and on the Downloads tab, with nothing to download.

## Testing

- API: visibility at request and at build (another member's private file, a file made private or trashed after the request), another member cannot read, poll, download or delete an export, limits, cancel mid-build, retention cleanup.
- Worker: originals byte for byte; JPEG from HEIC and RAW keeps `DateTimeOriginal` and GPS and is upright; a file that fails conversion goes as its original; equal names; ZIP64 above 65,535 entries is not built in tests, the switch is unit-tested.
- Web unit: the dialog, `ExportHub` (progress, cancel, ready starts the download, failure), the Downloads tab states, a viewer's selection bar.
- e2e: select two photos, download as JPEG, the ZIP arrives and holds two `.jpg` files; Download album; the Downloads tab lists them.
- UI check at 1440 and 375, en and ru: the selection bar, the dialog, the snack bar while building, the Downloads tab (empty, building, ready, failed).

## Left to the builder

- The ZIP library (any that streams with ZIP64 and stored entries), the poll interval for `done`, the exact quality and chroma settings, the icon names.
- Where `ExportHub` keeps its state and how the snack bar is shown, within the shell's existing patterns.
- The migration's index choices.

## Docs to update in the change

`backend.md` (exports, the job, retention), `frontend.md` (selection for viewers, the dialog, `ExportHub`, Settings → Downloads), `authentication.md` (who downloads), the roadmap (A10a and A10b, with the removed member's download in A10b), and `CLAUDE.md` if a new runtime dependency needs a note.
