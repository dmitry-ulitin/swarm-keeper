# Documents of several pages (A8d)

**Status:** built (approved by the owner on December 31, 2026). Plan: `docs/superpowers/plans/2026-12-31-document-pages.md`. Items marked *(call)* are Claude's own decisions, made while writing this down.

## Why

The owner photographed both sides of an ID card. They are two photos now, and as documents they would be two documents: two titles, two cards, two files to send. The owner wants one document that is found once and handed over whole. A contract or a certificate on several sheets is the same case.

## Goals

- Join one's own pictures into one document with one title, date, tags and people.
- **Download gives one PDF, each picture on a page of its own** (the owner's decision).
- **Pages are stapled, not melted together** (the owner's decision): each stays the uploaded picture, can be turned, moved, added and taken out, and the PDF follows. The document can be taken apart again.
- The search finds words on any page and says on which.
- Uploaded files are never changed or lost.

**Not goals:** PDFs as pages or splitting a PDF; cropping; both sides on one sheet of paper; joining several documents that already have pages; guessing what belongs together; pages of videos; dragging pages with the mouse.

**Anti-goals:** a picture that the family starts to see without its owner being told; an old PDF sent instead of the corrected one; a page left behind when its document is deleted, hidden or restored; a photo's place of shooting sent to a bank inside a PDF.

## Approaches

1. **Glue once.** A new PDF is made of the pictures and lives like any uploaded one. Least work. A crooked side or a wrong order means doing it all again, and the pictures stay beside it as doubles.
2. **Staple (picked by the owner).** The document keeps its pages in order; the PDF is made of them, again after every change. More work: the trash, visibility, search and export must treat the pages as one thing.
3. **A new kind of record with a list of files.** The same from outside, but turning, the check for doubles, previews and purging would all be made a second time. Dropped.

## What one sees

### Joining

In Photos, select two or more photos, More → **Join into a document** («Объединить в документ»). It is there when every selected item is one's own photo. **Make a document** stays and makes a document of each.

The photos leave the timeline. The message says "Joined into a document" with **Undo** and **Open**, as Make a document does.

- The order is by the time of shooting, then by file name *(the order by time is agreed; the name is a call)*.
- The title comes from the first page's file name, as for any document (or is its title, if it was a document). The date is empty. Tags are those of all the photos together *(call)*, at most 20, as on any document.
- If one photo is private and another is seen by the family, the document is private.

### The page of a document with pages

```
← Documents
 ┌───────────────────┐   ID card
 │      front        │   Date · Tags · People
 └───────────────────┘   2 pages · 3.1 MB
  Page 1            ⋮    Text on 2 pages
 ┌───────────────────┐   Only you see it
 │      back         │
 └───────────────────┘   [⤓ Download PDF] [Open] [✎ Edit]
  Page 2            ⋮    [Show to family] [Take apart] [Delete]
 [ + Add a page ]

 ⋮  Turn · Move up · Move down · Download original file · Take out of the document
```

On a narrow screen the pages come first and the panel after them, as today.

- **Turn** works as for a one-file document, on that page.
- **Move up / down** act at once; the first page has no "up", the last no "down". The first page is the document's cover.
- **Add a page** has two items: **Upload a picture**, and **Choose from Documents**, a list of one's own documents that are single pictures. A one-picture document has the button too: that is how one joins sides that are in Documents already. New pages go to the end.
- **Take out** returns the picture to where it was before: a photo to Photos, a document of its own to Documents. The message has **Undo**. When one page is left, the document is an ordinary one-picture document again, with its title, date, tags and people.
- **Take apart** returns all pages at once. It asks first, because the title, date, tags and people given to the document go *(call)*. "Move to photos" is not offered for such a document; this is its counterpart.
- **While the PDF is made**, Download and Open are disabled and a line says "Preparing the PDF…", so nobody sends an old one *(call)*. If it cannot be made, the line says so with **Try again**; the pages are all there.
- Adding a page to a document that the family sees shows it to the family. If the picture is private, a dialog asks first *(call)*.
- A search's fragment on the card opens the PDF at its page, as for any PDF.

**Who may.** Joining, adding, moving, taking out and taking apart: the document's owner alone, because this changes where their pictures are and who sees them (as with Make a document) *(call)*. Turning a page and the title, date, tags and people: whoever may describe the document, as today. A viewer sees the pages and downloads the PDF and the original files.

## Rules

### Data (migration `document_pages`)

A document with pages is an asset of its own, `kind = 'document'`, and its file is the finished PDF. Its pages are the assets they were, with a kind of their own:

- `asset.kind` gets `page`. Everything that names the kinds it reads leaves pages out by itself. **`page` never appears in an API answer.**
- `asset.page_of` (uuid, FK `asset`) and `asset.page_number` (from 1): both set for a page, both null otherwise (check). `(page_of, page_number)` is unique, deferrable, so that pages can change places.
- `asset.page_before` (jsonb, null): `{ kind, visibility }` of a page before it became one.
- `asset.pages_version` (int, null): set only on a document with pages; grows with every change of the pages or their pictures. `asset.pdf_version` (int, null): what the shown PDF was made of. `asset.pdf_error` (text, null): `PDF_FAILED`. The PDF is ready when the two versions are equal and no page waits for a turned copy: a turn that was asked for counts at once.
- A document with pages always has at least 2 and at most 100 *(call: as many as the text recognition reads)*.
- **A page always has the owner, visibility, `deleted_at`, `deleted_by` and `trashed_with_member` of its document.** They change in one transaction, in one helper.
- `asset_owner_upload_live_unique` leaves out pages and documents with pages. Until its first PDF is ready, a document shows the file of its first page, so it has a cover at once; `blob_id` is never null.
- The page keeps its own tags, people, albums, favorites, description, faces and `document_meta`; nothing shows them, as with a photo made a document today, and they are there again when it is taken out.

### Changing the pages

- **Locks:** the document first, then its pages by id, then blobs, then faces. Whoever changes a page (a turn, a corrected copy that is ready) reads `page_of`, locks the document, then the page, and checks `page_of` again.
- **Joining** takes live photos and one-picture documents of the caller, `ready`, whose file is an image. The new document gets the union of tags; the people of those that were documents; the first date among them. The faces are let go as for Make a document.
- **Adding to a one-picture document** makes a document with pages out of it: that picture becomes page 1, and title, date, tags and people move to the new document. Its id is new; every `/documents/:id` route takes the id of a page for its document, and the web puts the right address in place.
- **The last but one page taken out:** the page that stays becomes the document (`kind = 'document'`) and gets the title, date, tags, people and visibility; the record with pages goes for good with its PDF, leaving a tombstone.
- **What a page gets back:** its kind before, and its visibility before unless the document's was changed since: changing the document's visibility writes the new one into `page_before` too. If the owner has the same uploaded file live by then (restored from the trash meanwhile), the page is dropped, as restoring does.
- Every change bumps the document's `updated_at` and `pages_version` and asks for a new PDF.

### Making the PDF (`document.build-pdf`)

- The request sends the job in its own transaction, with the document, the `pages_version` and the id of the blob to be made. It starts 2 seconds later, so that quick changes make one PDF; a job whose version is no longer the document's does nothing.
- Each page is an A4 sheet, portrait or landscape as the picture is, the picture whole in the middle with a margin of 10 mm *(call: prints on any printer and looks the same everywhere)*.
- **Full quality:** the bytes of a JPEG go in as they are, turned on the sheet when only their EXIF says how. A PNG goes in without loss. HEIC, RAW and the rest become a JPEG of the quality the corrected copies have.
- **No EXIF, GPS or XMP in the PDF.** The colour profile stays, or phone pictures look faded.
- It is written page by page straight to the storage, so memory does not grow with the number of pages. A small writer of our own does it, without a new dependency: a page with one picture is a few PDF objects *(call)*. Tests read the result with pdf.js.
- Its file identifier holds the blob's id, so the bytes equal no other file's.
- Settling, in one transaction: the blob, `ready`, with `page_count` and the previews of the first page; the document's `blob_id`, `pdf_version`, `picture_version + 1`; the file it showed before goes, unless a page uses it (the first page's, until the first PDF). If the version changed meanwhile, the objects go to `orphan_object`.
- After the last attempt `pdf_error` is set. The nightly cleanup asks again for a PDF that is behind and has no job, but not for a failed one; Try again does.

### Text and search

- Text belongs to the pages: each page's picture is read by the job there is, once, whatever its place. Turning a page reads that page again; moving it reads nothing.
- The search looks at the pages of a document through one helper: for a document with pages, the text of each page's file under the page's number; for others, as today. The PDF itself is never read; the text safety net skips it and covers pages.
- `text` of the document adds its pages up: pending while one is, failed only if all are.

### Everything around

- **Trash:** a document goes there, comes back and is purged with its pages; the trash shows one tile. Restoring never drops a single page: if its file is live elsewhere, both stay. `purgeAssets` adds the pages of the documents it is given, and never takes a page alone.
- **A member who leaves or comes back:** the same, in `trashPrivateFiles` and `restoreMemberFiles`. A document with pages counts as one file wherever files are counted for people.
- **Uploading a file that is a page** answers "already exists" and names the document, never the page, both when the upload starts and when it is verified. Verifying an upload never purges a page from the trash as a double.
- **Tags:** counts of photos name photos and videos instead of "not a document".
- **Archive export:** the uploaded files, as now: `Documents/<title>/<01> <name>` for each page, with its sidecar, whose `document` gets `page` and `pages` beside title and date; tags and people are the document's. The PDF is not in it: the pages are, and it is made of them *(call)*. The record with pages is no file of its own there.
- **ZIP downloads** hold no documents, as today.
- **Older clients** see an ordinary PDF document.

### API (additive)

- `POST /documents/join` `{ assetIds }` (2–100) → `201 DocumentDetail`.
- `POST /documents/:id/pages` `{ assetIds, at? }` adds pages, at the end or as number `at`.
- `PUT /documents/:id/pages` `{ assetIds }`: the order; exactly its pages, else `409 PAGES_CHANGED`.
- `DELETE /documents/:id/pages/:pageId` takes one out. `POST /documents/:id/split` takes it apart, also as the Undo of joining → `{ assetIds }`.
- `POST /documents/:id/pdf` asks again after a failure.
- The routes that change pages answer with `DocumentDetail`, whose `id` may be another (above).
- Every document gets `pdf` (`making`, `ready`, `failed`; null for a one-file document), in lists too: a card must not open a PDF that is not there. `DocumentDetail` gets `pages` (`{ id, number, originalName, size, pictureVersion, edits }[]`, null for a one-file document) and `canArrange`.
- `GET /documents?joinable=true` lists the caller's own documents that can become pages. `pageCount` is the number of pages, `mime` is `application/pdf`, also before the first PDF; `size` is the PDF's, or that of the pages together before the first one.
- Pages use the routes of assets by their id: `/thumb`, `/preview`, `/file`, `/original`, `/edits`. `/original` of a document whose PDF is not ready is `404 PDF_NOT_READY`; its file name is the title with `.pdf`.
- Errors: `403 FORBIDDEN`; `404 DOCUMENT_NOT_FOUND`, `NOT_FOUND { id }`; `409 PAGE_NOT_SUPPORTED { id }` (a video, a PDF, a document with pages, a page of another document), `PAGE_NOT_READY { id }`, `TOO_MANY_PAGES { max }`. All or nothing.
- Making a document with pages a photo is `409 KIND_NOT_CONVERTIBLE`. A route that takes any asset by id takes no page except those named above: `NOT_FOUND`.
- Audit: `document.join`, `document.pages` `{ change }`, `document.split`, in the transaction of the change; never file names or titles.

### Web

- The document page asks again while the PDF is made or a page's text is read: every second at first, then every five.
- Upload a picture hands the file to the upload queue; when it is done, the picture is added, also if one has gone to another page of the app meanwhile. If the app is closed before that, it stays a document of its own *(call)*. A picture one has already is added as it is: a photo then leaves Photos, and Undo returns it.
- Buttons of a page that act are blocked while a change is on its way.
- New strings in `gallery` and `documents`, en and ru. New icons if there are none: up, down.

## Docs in the same change

`backend.md` (data model, job, storage, API, export), `frontend.md` (documents, selection), `authentication.md` (who may), the roadmap (A8d), the glossary (page / страница), the DocumentCard and `CLAUDE.md` (a document's file may be made of its pages; a page follows its document).

## Tests

- **PDF:** JPEG with and without an EXIF orientation, turned, PNG with transparency, HEIC, grey and CMYK JPEG; sizes and order read back with pdf.js; no EXIF or GPS in the bytes; the JPEG's own bytes inside; 100 pages without memory growing.
- **Pages:** join, add, move, take out, down to one, take apart, Undo of each; mixed visibility; a change while a PDF is made; the last failure; two people changing at once.
- **As one thing:** trash, restore with a page's file live elsewhere, purge, nightly purge, a member leaving and returning, show and make private, archive export, "already exists".
- **Search:** a word on the second page, its number after moving, words spread over two pages, no double from the PDF.
- **Access:** somebody else's private picture and another family's are `404`; a member cannot rearrange another's family document; a page is on no list, count, map, album, filter or person's photos.
- **Migration:** up and down; down leaves pages as what they were before and removes the documents with pages, also as an owner whom row security holds back.
- **End to end** (en and ru): join two photos, turn one, swap them, download the PDF and check its pages, find the document by a word on the back, take it apart.
- **Screens** at 1440 and 375 px, both sizes of the interface: two pages and ten, making, failed, menus open, choosing from Documents, a long title.

## Size

About as much as turning pictures, or a little more. No new service and no new dependency. An update needs `pnpm db:migrate`.

## Left to the builder

The form of the SQL for the text of pages; how the list in "Choose from Documents" looks and searches; how the PDF's colour spaces are written; the concurrency of the job; the wording of messages.
