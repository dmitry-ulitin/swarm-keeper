# A10b. Archive export — design

December 22, 2026. Status: approach and behavior approved by the owner in conversation; items marked *(my call)* were settled while writing this down. Second half of the archive export, on top of A10a (`2026-12-21-download-zip-design.md`).

## Intent

Nobody loses their files, and the archive outlives the app (`backend.md`, section 7, "Open export format"). A member takes everything of their own; an owner or admin takes the family's archive; a person who left or was removed takes their private files from the email, without rejoining (required by the owner since A6c).

## Goals

- **Download everything of mine** in Settings → Downloads, for every role: the caller's own live photos, videos and documents, private ones included.
- **Download the family archive** there too, for owners and admins (`archive:export`, so the 2FA rule applies): every family file plus the caller's own private ones. The screen says that other members' private files are not included.
- Originals in folders by year, documents apart, a JSON sidecar next to each file.
- Parts of about 10 GB, each a ZIP that opens on its own. An email when all are ready, linking to Downloads. Parts are kept 7 days.
- Before starting, the person sees the number of files, the size and the number of parts.
- One archive export per person being prepared at a time.
- The leaving and removal emails link to a **Your private files** page. It needs sign-in to the person's account, which outlives the membership. The archive is built when they ask, not in advance, and is available until the date the files are erased.

## Non-goals

- JPEG conversion, XMP sidecars, importing an export back, incremental exports.
- An email when an export fails (Downloads shows it) *(my call)*.
- Finding the private-files page without the email; downloading without signing in.

## Anti-goals

- Another member's private file, or the title of another member's private album, in anyone's export.
- The remover, or the audit log, learning whether a departed person had private files or took them.
- A departed person reaching anything but their own private files that left with them.
- A failure at hour ten throwing away the parts already built.
- Unpacking all parts into one folder overwriting files.

## Approaches

1. **One export, a chain of part jobs, on A10a's machinery (chosen).** Each part is a job of its own; finishing one queues the next. A retry repeats one part, and other people's exports get their turn between parts.
2. **One long job building every part.** Less schema, but it outruns the 6 h job expiry on a large archive and a retry starts from the beginning.
3. **A separate tool for the operator.** Members could not take their own files. Rejected.

For the email link, the owner chose **sign-in required** over a secret link: a forwarded email or a stranger in the mailbox opens nothing.

## Design

### Contents

- Entries: `<year>/<name>` for photos and videos, the year taken from `sort_at`; `Documents/<name>` for documents. Trashed files are left out.
- Names are cleaned as in A10a and made unique **across the whole export**, fixed when it is requested, so parts unpack together safely *(my call)*.
- Sidecar `<file name>.json`, UTF-8, with a `version` field: original name, kind, capture time (local time and offset apart), file and upload times, place, camera, visibility, uploader's name, album titles, and a document's title, date, tags and people. Albums are only those the requester sees; for a departed person, only their own hidden ones.

### Parts and jobs

- New archive table `export_part` (RLS through `enable_family_rls`): export, number, asset ids and entry names in order, bytes, size, storage key, status. `export.kind` gains `mine`, `family` and `departed`.
- Files are split in timeline order at 10 GiB of originals or 5000 files; a larger single file is a part by itself. The A10a limits on the whole export do not apply.
- Part jobs run in the `export.build-large` lane. The transaction that marks a part ready queues the next one, or, after the last, marks the export ready and queues the email job. A part that fails its last attempt fails the export, and its objects go to `orphan_object`.
- The build checks access again: membership for `mine` and `family`, `archive:export` for `family`, and visibility for each file. What is no longer visible is skipped and counted.
- Storage temporarily holds a second copy of what is exported. The docs tell the operator.
- The three-at-once limit of A10a does not count archive exports. A second one being prepared is `429 EXPORT_BUSY { maxActive: 1 }`.

### API

- `POST /exports/mine`, `POST /exports/family`, each with `/estimate` answering `{ items, bytes, parts }`.
- `Export` gains `parts` (number, size, status); `GET /exports/:id/parts/:n/file` answers a 302 to a presigned URL. `GET /exports/:id/file` on an archive export is `409 EXPORT_IN_PARTS`.
- A family export writes the audit event `archive.export` in the request's transaction, with **no counts**: they would include the requester's private files *(my call)*. "Mine" and departed exports write none.

### A departed person

- Routes under `/departed/:familyId`: a summary (family name, files, bytes, parts, erase date, the current export), start, cancel, and a part's file. They need a session, not a membership.
- Every query is limited to assets with `owner_id` = the session's user, `visibility = private` and `trashed_with_member`. With none left the answer is `404`, the same as for a family that does not exist.
- Files the person had put in the trash before leaving are not included.
- Parts expire after 7 days or on the erase date, whichever is first.
- If the person rejoins, their departed export is dropped: the files are back in the archive.
- The email always carries the link and the same text ("if you had private files…"), so it reveals nothing.

### Web

- Downloads: the two actions at the top, a confirmation with the estimate, and archive exports listed with progress and a Download button for each part.
- `/private-files/:familyId`, outside the family pages: what is there, until when, Prepare the archive, progress, parts; an empty state when nothing is left. Sign-in returns to it.
- en and ru, tokens only, checked at 1440 and 375.

## Testing

- API: another member's private file and private album title never appear; a member and a viewer cannot export the family; a departed person reaches only their marked files, and a stranger gets the same 404 as for a missing family; the audit event has no counts.
- Worker: splitting, an oversized file, names unique across parts, retry of one part, cancel between parts, access lost mid-export, expiry capped at the erase date, one email.
- Lifecycle: leaving drops exports and parks every part's object; rejoining drops the departed export.
- e2e in en and ru: everything of mine with the email; removal, the email link, sign-in, download.

## Left to the builder

Component layout and wording, the exact sidecar field names, indexes, and how the new `Export` values pass `oasdiff` (additive only).

## Docs to update

`backend.md`, `authentication.md`, `frontend.md`, the roadmap, and in `CLAUDE.md` the `FamilyDb` invariant: a departed person's context comes from their own marked files, not from a `member` row.
