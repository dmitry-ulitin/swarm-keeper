# Uploading photos from a ZIP — design

December 24, 2026. Status: the approach was chosen by the owner in conversation; items marked *(my call)* were settled while writing this down and wait for approval.

## Intent

The owner downloads albums from Google Photos with its Download button, which gives a small ZIP holding only photos (no JSON files beside them). Today the upload names the archive and asks to unpack it first. That step should go away: drop the ZIP, and its photos upload.

## Goals

- A ZIP works wherever files are picked or dropped: the Upload page, the header's Upload button, the timeline and Documents. A ZIP inside a dropped folder works too.
- Its photos, videos and PDFs join the queue as separate files, as if the folder had been dropped: progress, retry, duplicates, the end-of-run message and Show to family all stay as they are. In Documents, its PDFs and images become documents.
- A photo without a capture time of its own gets the file date recorded in the ZIP.

## Non-goals

- Google Takeout's JSON files (dates, places, descriptions). A later step, which must also be able to complete photos already uploaded.
- Creating an album named after the ZIP.
- RAR, 7z, tar: still "unpack it first". So is a ZIP inside a ZIP *(my call)*.
- Password-protected ZIPs; resuming after the tab closes.

## Anti-goals

- Unpacking a whole archive into memory at once.
- Sending bytes the archive already has.
- One bad file, or one bad ZIP, stopping the others.

## Approaches

1. **Unpack in the browser (chosen).** The queue gets separate files, so everything it does works unchanged and duplicates are never sent. The tab stays open until the end, as with any upload. A very large compressed video can strain a phone's memory.
2. **Send the ZIP and unpack it on the server.** The tab could close sooner, but the whole ZIP travels every time and is stored twice for a while, and it needs a job, protection from hostile archives and a results screen. Worth returning to for Takeout archives of tens of gigabytes; approach 1 does not stand in its way.

## Design

### Reading

- Only the ZIP's list of contents is read at first, so its files appear in the queue at once. Each one is taken out when its turn comes (at most two at a time) and let go when it settles; a retry takes it out again.
- An entry stored without compression, as photos often are, is a slice of the ZIP and takes no memory. A compressed one is unpacked by the browser.
- Library: `@zip.js/zip.js` *(my call)*. It reads parts of a file without loading it whole, handles archives over 4 GB and checks each file's checksum. It loads only when a ZIP is picked, so the app's first download does not grow.

### What is taken

- The file's name without its folders. Its type comes from the extension.
- Folders and system leftovers (`__MACOSX/`, `._*`, `.DS_Store`, `Thumbs.db`) are ignored silently. Anything else that cannot go up counts as skipped, as today.
- File date: the exact time when the ZIP has one, else its local time read in the browser's zone. An empty date (January 1, 1980) counts as none, and the photo falls back to the upload time *(my call)*.

### When something is wrong

- A ZIP that cannot be opened (damaged or password-protected) is named in the upload summary and in a message: "Couldn't open photos.zip". Other files go on.
- A damaged file inside it fails alone, like any failed upload, with its own text.
- Leaving the page asks first while a ZIP is being read. Switching the family or signing out drops its files like any others, and the family switch asks first.

### Web

- The file pickers also offer `.zip`. The hints say that a ZIP can be dropped, in en and ru. "Unpack it" stays for the other kinds of archive.

## Testing

- Unit: stored and compressed entries, folders, system leftovers, Cyrillic names, both kinds of date and the empty one, a damaged entry, a damaged ZIP, a password, a ZIP in a ZIP, a ZIP in Documents, retry, a family switch while reading, no more than two files taken out at once.
- e2e in en and ru: a ZIP with two photos and a text file is dropped, both photos reach the timeline, and the same ZIP again gives only duplicates.
- By hand, before merging: one of the owner's own Google Photos ZIPs, looking at which dates photos without a capture time get.

## Left to the builder

How the queue holds a file not yet taken out, how the drop handlers count a ZIP's files, wording, and where the reader lives within the upload feature.

## Docs to update

`docs/architecture/frontend.md`, "Uploading from a computer".
