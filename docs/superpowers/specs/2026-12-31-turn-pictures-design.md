# Turning pictures (A8c)

**Status:** built (approved by the owner on December 31, 2026). Plan: `docs/superpowers/plans/2026-12-31-turn-pictures.md`. Items marked *(call)* are Claude's own decisions, made while writing this down.

## Why

The owner photographed both sides of an ID card with a phone, and one side lies the wrong way in the archive. A phone held flat above paper often guesses wrong which way is up and writes that into the file, so this will keep happening. A paper that lies on its side is hard to read, cannot be sent to anyone as it is, and its text is hardly recognized, so the search does not find it.

Turning is the first correction of a picture. The owner expects others later, so what is built here has to carry them.

## Goals

- Turn a picture by 90° steps, in the photo viewer and on the document page. It stays turned for everyone who sees it, everywhere it is shown.
- **Download** gives the turned picture. **Download original file** beside it gives the uploaded file (the owner's decision).
- A turned document is read again, so the search finds its words.
- The uploaded file never changes, and one can always go back to it.
- Another kind of correction can be added later without changing how corrected pictures are stored, shown or downloaded.

**Not goals:** turning PDFs and videos; turning a whole selection; free angles, cropping and other corrections; guessing the right way up; joining two photos into one document (the ID's two sides stay two documents; its own step, probably the next one); turned pictures in the archive export.

**Anti-goals:** a picture that loses quality with every turn; a name on a face that ends up on another face; a member learning from a turn that somebody else has the same file.

## Approaches

1. **Remember the angle, turn the picture where it is shown.** Cheapest. Every place that shows a picture would have to know, the native app too; downloads and text recognition need the server anyway; other corrections do not fit.
2. **Keep a list of corrections and make previews by it.** Fits any correction and takes little space. Previews, text, faces, zoom and downloads all hang on the file's bytes, and each would have to learn about versions.
3. **Keep a list of corrections and a finished, corrected copy (picked by the owner).** The asset starts showing the copy, an ordinary file to the rest of the archive. It costs a second full-size file for each corrected picture, and the date, place and faces have to be carried over.

## What one sees

**Viewer**, for a photo one may describe:

```
 ×  31 December 2026      ☆  ⓘ  🗑  …  ⟳  [👥 Show to family]  [⤓ Download ▾]
                                       │                          ├ Download
                                       └ Turn (R)                 └ Download original file
```

**Document page**, for an image one may edit:

```
 [⤓ Download]  [⟳ Turn]  [✎ Edit]
 [Download original file]  [Show to family]  [Move to photos]  [Delete]
```

- One press turns by 90° clockwise, at once on the screen; three quick presses turn to the left. One button, not two *(call: the viewer's bar is full)*. The R key does the same in the viewer.
- The presses are gathered: the server is asked 600 ms after the last one, or at once when one leaves the picture *(call)*.
- Until the copy is ready, the picture stays turned on the screen, the frames of faces are hidden and zooming waits. Then the new picture takes its place without a flash. Leaving meanwhile loses nothing.
- **Download original file** is there only for a corrected picture. The viewer's Download is then a menu; on a narrow screen both are items of More.
- While the copy is made, Download is disabled, so nobody sends the wrong picture *(call)*.
- A full turn brings back the uploaded file itself and removes the copy. There is no separate "Reset" while turning is the only correction *(call)*.
- If the copy cannot be made, the picture goes back to how it was, and a message says so with **Try again**.
- Information shows the size and dimensions of what is shown.

**Who may:** those who may describe the file (`mayDescribe`): the owner, and member and up for the family's files *(call)*. A viewer sees the result and downloads both files. Another member's own record of the same file does not turn.

## Rules

### Data (migration `asset_edits`)

- `asset.blob_id` stays what the archive **shows**, so everything that reads through it follows by itself.
- `asset.original_blob_id` (uuid, FK `blob`, null): the uploaded file, set only while a copy is shown. `asset_family_original_blob_idx` on `(family_id, original_blob_id)` where not null.
- `asset.edits` (jsonb, null): the corrections in the shown copy, `{ "turn": 90 | 180 | 270 }`, clockwise from the uploaded file as it was shown (upright by its EXIF). A later correction is another key. Check: `edits` and `original_blob_id` are both null or both set.
- `asset.edits_wanted` (jsonb, null): what a copy is being made for. `asset.edits_error` (text, null): `EDIT_FAILED`, cleared by the next request.
- `asset.picture_version` (int, default 0): grows each time another picture is shown.
- `asset_owner_blob_live_unique` is replaced by the same rule over `coalesce(original_blob_id, blob_id)`: an owner never holds the same uploaded file twice.
- A copy is a `blob` of its own and belongs to one asset. Its XMP `InstanceID` is its blob's id, so its bytes equal no other file's: two members who turn the same photo get two copies, and no unique rule can be hit *(call)*.

### Making the copy (`asset.render-edits`)

- The request writes `edits_wanted` and sends the job in one transaction. The job carries the asset, the edits and the id of the blob to be made, so a retry overwrites its own objects. A job whose edits are no longer the wanted ones does nothing.
- It always starts from the uploaded file: decoded upright as processing does (`uprightSource`: HEIC, RAW), then turned. PNG stays PNG; everything else becomes a JPEG of high quality *(call)*. EXIF, GPS and XMP are copied as for print JPEGs, with the orientation set to normal; that part of `print-jpeg.ts` is shared.
- It makes the previews, then settles in one transaction, locking the asset, its blobs, then the faces (the order the purge uses):
  - the copy's `blob`, already `ready`, with its derivatives and a copy of the original's `photo_meta` (place names included, orientation 1);
  - the asset: `blob_id`, `original_blob_id`, `edits`, `edits_wanted = null`, `picture_version + 1`, `updated_at`. The capture time, `sort_at`, tags, albums, favorites, description and a place by hand are the asset's own and stay;
  - faces, below; text is asked for when it is a document;
  - the former copy, if there was one, goes with its derivatives, text and faces.
- When the wanted edits changed meanwhile, or the asset was erased, the objects just written go to `orphan_object`.
- The last failed attempt sets `edits_error`, clears `edits_wanted` and parks its objects. The nightly cleanup sends the job again for `edits_wanted` without one.
- Going back to the uploaded file needs no job: the same settling, in the request.

### Faces

- The asset's `face` rows, also those a document has from when it was a photo, are turned with the picture by the difference between the shown and the new turn. The turn is exact, so nothing is guessed.
- Found faces lose their `blob_face`, and the copy is looked at like a new photo. `spreadFaces` then ties each to the face found at its place, as after a change of the model: names, refusals and deletions stay. Faces missed while the photo lay on its side are found now.
- Drawn faces get a new picture (`face.crop`) under a new key, since browsers keep what a key gave them *(changed after the review)*. Averages are made again (`markStale`), and grouping is asked for.

### Where the uploaded file counts, not the shown one

- **"Already exists"** (upload init, `VerifyUpload`) matches the shown and the uploaded file of assets the caller may be told about, as today. So uploading the crooked file again answers "exists", and so does uploading the downloaded copy.
- **Restoring** from the trash or with a returning member looks for a live record of the same uploaded file.
- **Purge** erases both files; a blob is in use while any asset names it in either column.
- **Archive export:** the uploaded file, with `edits` in its JSON sidecar and the places of faces turned back to fit that file *(call: a full copy of the archive is made of originals)*.
- **ZIP downloads:** "Originals" promises each file exactly as it was uploaded, and keeps to that. "JPEG (for printing)" takes the corrected pictures, and its hint says so *(call)*.

### API (additive)

- `PUT /assets/:id/edits` `{ turn: 0 | 90 | 180 | 270 }`, `operationId: setAssetEdits`. Answers `200` with `Edits`. The value is the whole wanted turn, not a step, so a repeated request is harmless; the last one wins. Errors: `400 INVALID_REQUEST`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 EDIT_NOT_SUPPORTED` (a PDF, a video, or a file that is not `ready`).
- `Edits`: `{ turn, wanted: number | null, failed: boolean, pictureVersion, width, height }`. Asset details and `GET /documents/:id` get `edits`.
- `GET /assets/:id/edits`, `operationId: getAssetEdits`: the same `Edits`, for photos and documents alike. The client asks while `wanted` is set: every second at first, then every five *(added while planning)*.
- `GET /assets/:id/file`: a 302 to the shown file at full size, as an attachment, `no-store`. For an uncorrected asset that is the uploaded file. A copy that became a JPEG is named `.jpg`. `GET /assets/:id/original` stays the uploaded file.
- `pictureVersion` goes with every asset id the web makes a picture's URL from: timeline items, details, documents, the trash, covers of albums and periods, map circles, and photos of faces. A face's own picture goes by it too: a person has `faceVersion` beside `faceId` *(added after the review)*. The web adds `?v=` when it is above 0. Without it a browser shows the old picture for up to 50 minutes, since the redirect behind the stable URL is cached. A counter, and not the blob's id, which would tell that two records share a file.
- Audit: `asset.update { fields: ['turn'] }`, in the transaction of the request.

### Web

- The gathering of presses, the request and the waiting are one service in `web-core`, `PictureTurns`, used by the gallery and the documents, since features do not import each other.
- Zoom and Download read `/file`; Download original file reads `/original`.
- When a copy is ready, the lists behind (timeline, album, documents) change that one item in place: version, width and height. The timeline lays its row out again.
- New icon `rotate_right`. New keys in `gallery` and `documents`, en and ru.

## Docs in the same change

`backend.md` (data model, the job, API, storage), `frontend.md` (viewer, documents, picture URLs), `authentication.md` (who may turn), the roadmap (A8c), and `CLAUDE.md` (an asset shows `blob_id`; the uploaded file is `coalesce(original_blob_id, blob_id)`; originals are read through one helper).

## Tests

- **API:** each turn for JPEG with and without an EXIF orientation, HEIC, RAW and PNG; date, camera and GPS in the copy; turning twice starts from the uploaded file; a full turn returns to it and erases the copy; a newer request beats a running job; the last failure leaves the old picture; purge erases both files; uploading either file again answers "exists"; restoring beside a live record; both kinds of ZIP and the archive export.
- **Faces and text:** a named, a refused, a deleted and a drawn face keep their meaning after each turn and after going back; a document's words are found after the turn.
- **Access:** a viewer is refused; another member's private photo and another family's are `404`; two members with the same bytes turn independently, and no answer tells either of the other.
- **Web:** three presses make one request; leaving sends it at once; the failure message; the Download menu; no turn for a PDF, a video or a viewer.
- **End to end** (en and ru): turn a photo in the viewer, find it turned in the timeline, download both files; turn a document and find it by a word.
- **Screens** at 1440 and 375 px, both sizes of the interface: the viewer and the document page while turning, turned, failed and with the menu open; portrait and landscape.

## Left to the builder

JPEG quality and chroma; how the stage fits a turned preview; how long the client keeps asking; the queue's concurrency (a 48 MP photo takes about 190 MB decoded); the wording of messages.
