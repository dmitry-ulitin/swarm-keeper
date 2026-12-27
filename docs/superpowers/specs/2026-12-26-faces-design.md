# Faces on photos (A15)

**Status:** approved 2026-12-26.

Items marked *(call)* are Claude's own decisions, made in the conversation without an explicit answer or while writing this down.

## Why

To find every photo of a person, and to know years later who is on the old ones. A family archive has thousands of photos, so nobody will name them one by one: the archive finds the faces and puts similar ones together, and people only say who it is.

The owner already works this way in Lightroom: import, open the list of recognized faces, confirm or name people, delete strangers. The archive should feel the same after an upload.

## Goals

- After an upload the archive finds faces on the photos by itself and groups the ones that look alike.
- A group is named once. Later photos of that person come as a suggestion to confirm.
- **No name without a person's confirmation**, anywhere.
- A page where many groups are sorted out quickly, on a computer and on a phone.
- Names on the photo itself, with corrections and faces marked by hand.
- Photos filtered by one or several people; faces instead of initials on people's cards.
- Everything runs on the family's server. No photo or face leaves it.

## Non-goals

- **Faces and names already marked in Lightroom** (XMP face regions, in the file or in an `.xmp` beside a RAW). A piece of work of its own, possibly later (the owner); on the roadmap.
- Writing names into photo files.
- Faces in videos and documents.
- People marked without a place on the photo ("somewhere in the crowd").
- Guessing age, sex or mood. *(call)*
- Notifications about new faces; turning recognition off for one family. *(call)*
- Merging two people (refused by the owner on 2026-12-20). Naming two groups alike covers the need here.
- Filtering albums, documents and the trash by person.

## Anti-goals

- Someone learning anything from another member's private photo: a face, a count, a name, a suggestion.
- A wrong name that appeared by itself.
- The same mistake suggested again after "no".
- Uploads or previews waiting for face recognition.
- Work lost when the model is replaced: names, refusals and deletions survive it.

## Approaches

**How much the archive does**

1. **Finds and recognizes (picked by the owner).** Least work for the family, the most to build; children and old photos will be confused more often.
2. **Only finds.** Simpler, but a name has to be picked on every photo, so thousands stay unnamed.
3. **All by hand.** Quickest to build, enough for a few dozen old photos only.

**Where recognition runs**

1. **In the existing worker (picked by the owner).** One more step after the previews, on a queue of its own. No new service, the same database. The grouping is ours to write, and the worker gets much heavier.
2. **A Python service on the same queue.** The widest choice of ready tools, but a second language, one more container, its own tests and updates. `backend.md` keeps this road open.
3. **Immich's recognition container.** Finds and compares faces already, but is made for Immich and may change with any of its versions; the grouping would still be ours.

A cloud service was never on the table: the family's faces would leave the server.

**Which model**

1. **InsightFace `buffalo_l` (picked by the owner).** The most accurate of the open ones considered. Its models are licensed for non-commercial research only; the owner's project is personal and for research, and the model is replaced if that changes.
2. **AuraFace or SFace with YuNet.** Free for any use, somewhat less accurate.

**The page where faces are sorted out** (the owner tried clickable mockups of all three)

1. **Stacks on the People page, as in Lightroom.** Everything in one place, but a group has to be opened to be checked.
2. **A list (picked by the owner).** A page of its own, a row per group with several faces, the question and the buttons side by side, so mistakes show before confirming. Long on a phone.
3. **One at a time.** The easiest for older relatives, the slowest for many groups.

## How it behaves

### Finding

- Every photo is looked at once its previews are ready: newly uploaded ones and those already in the archive. Previews and uploads never wait for it.
- Faces too small or too blurred to compare are not offered. *(call)*
- A document becomes subject to this when it moves to photos. A photo made a document stops showing its faces; its marks are kept and come back with it. *(call)*
- A photo on which recognition fails stays an ordinary photo. The failure is recorded; faces can still be marked by hand. *(call)*

### Grouping and suggesting

- Faces that look alike and belong to nobody form a group: "Who is this?"
- Faces that look like an already named person form a suggestion: "Is this Grandma Valya?"
- The grouping is careful: better two groups of one person than two people in one. One person may come as several groups (a baby, a schoolboy); naming them alike puts them together.
- Taking a face out of a group before naming or confirming leaves it out: it stays unnamed, is not put back into that group, and the archive remembers it. Answering "No" to a suggestion is remembered for all its faces: they go back to "Who is this?" and that person is not suggested for them again. On family photos a refusal counts for the whole family. *(call)*
- When new faces join a group nobody named, the group grows; a new group is not made each time. *(call)*

### Naming

- One answer covers the whole group, except the faces taken out of it.
- A name is typed with suggestions from the family's people. A name nobody has makes a new card with that name only. An existing name in any case means that person, as on documents.
- If a relative named some of the faces meanwhile, their names stay, and the answer says how many faces were named.
- Every action on the page can be undone from the message that follows it.
- A confirmed face can be corrected from the photo: "another person" takes the name off and asks for the right one; the wrong one is not suggested for that face again.

### Strangers

- Deleting a group or a single face removes it from every list and from the photo. It does not come back by itself, even when the model is replaced. It can be marked again by hand.

### Private photos

- **What anyone sees depends only on the photos they see:** groups, their sizes, the faces shown, suggestions, counts on cards, avatars. A suggestion on a family photo never rests on names given to someone's private photos.
- Naming a group names faces only on photos the person naming it sees. A look-alike on another member's private photo is suggested to its owner alone.
- Two members may each have the same file. What one marks on a private copy never shows on the other's copy.
- When a private photo is shown to the family, its names are seen with it. When a photo is made private, its names go from everyone else's view.
- Faces on photos in the trash are not shown or counted; restoring brings them back. Erasing a photo erases its marks, and erasing its last copy erases the face data computed from it.

### Deleting a person

Their card's deletion unnames their faces, which return to "Who is this?". The confirmation says so, and counts only the photos the person deleting sees.

## Who may do what

| Action | Who |
| --- | --- |
| See names on a photo | Everyone who sees the photo |
| Name, confirm, refuse, correct, mark by hand on a family photo | Every member, **viewers included** (the owner's decision: older relatives know old photos best) |
| Make a card by naming a face with a new name | The same; only the name is set *(call)* |
| Delete faces on a family photo | Member and above *(call: it removes them for everybody)*; a viewer only frames they drew, and faces on their own photos |
| Anything on a private photo | Its owner only, whatever the role |
| Choose a card's face | Whoever may edit that card *(call)* |

This needs a permission of its own in `libs/shared/permissions`; `asset:create` still guards adding people everywhere else.

## What people see

The sketches show what is where; they are not finished drawings.

### New faces (from People)

```
 ← People
 New faces                                      8 groups left

 Confirm
 [☺][☺][☺][☺][☺][+33]   Is this Grandma Valya?   38 photos
                         [Yes, 38 photos] [No]

 Name
 [☺][☺][☺][☺][☺][+209]  Who is this?             214 photos
                         [ name…        ] [Name]   Delete
 ...
 Rare faces (41)  ▸
```

- Suggestions first, then unnamed groups, the largest first.
- Pressing a face takes it out of the group; pressing again puts it back. The last tile opens the whole group in place.
- After "No" the row becomes "Who is this?".
- Groups of one or two faces wait at the end, folded under "Rare faces", so that passers-by do not bury the family. *(call)*
- From a face one can get to its photo and back. *(call: old photos are often recognized by their surroundings)*
- On a phone the question and buttons go under the faces.
- Empty: every face is sorted out, new ones appear after an upload. While photos are still being looked at, the page says so. *(call)*

### The viewer

- Frames with names show only while Information is open; otherwise the photo is clean. A suggestion or an unnamed face has a dashed frame.
- Information gets "On this photo": a row per face. Pressing a row or a frame selects it and offers:
  - a named face: open the card, another person, use this face on the card, remove the mark (deletes the face from the photo);
  - a suggestion: Yes, No, Delete;
  - an unnamed face: a name field, Delete.
- "Mark a person" turns on drawing a frame over the photo, by mouse or finger, then asks for the name. A frame left without a name is not kept. *(call)*
- On a phone the same list is in the bottom sheet.

### People and cards

- The list stays a list, with faces instead of initials. People with no photos keep initials.
- Above it a line "New faces: 8 groups" with a button, only when there are some.
- A card gets its latest photos, their number leading to the photos filtered by this person, and "38 more similar faces" leading to that suggestion.
- The archive picks the card's face itself. One chosen by hand is shown to those who see its photo; others get one picked from photos they see. *(the second is a call)*

### The filter on the photos page

- A People group: a search field and the people with photos. Several people mean photos where they are all together.
- It works as the other conditions do: shown under the heading, kept in the address, and followed by the counts, the scale, the overview and the viewer's arrows.
- Only confirmed names count.

### A personal archive (A12)

Everything works the same; no text speaks of the family or of private. Ask `AuthService.personal`.

## Server

- **Two layers.** What the bytes say (where the faces are, the numbers they are compared by, which model) belongs to the `blob`, is derived and can be computed again. What people decided (who it is, refused people, deleted, drawn by hand) belongs to the `asset`, so that one member's marks never appear on another's copy of the same file.
- **Decisions keep the face's place on the photo**, relative to the upright picture. After the model is replaced, faces found again are matched to them by place.
- **Queue:** `asset.process-blob` does not change its result; the new job is asked for in the transaction that settles a blob, as the text of documents is. It is idempotent, one at a time per worker, retried, with a nightly safety net and a run at start for photos never looked at or looked at by another model. Failures leave a state on the blob.
- **Grouping** is a background matter too; a naming answers at once and the suggestions that follow from it may appear a little later. The family's photos are grouped once for all; each owner's private faces are compared with those and with their own, in a layer only they get.
- **Comparing** is done over plain numbers in the current PostgreSQL image; no extension. *(call)*
- **Tables** are archive tables under RLS with `family_id`. Changing a photo's marks bumps `asset.updated_at`; like tags, they travel in the asset's record.
- **Face pictures** are cropped by the worker, kept in storage as derivatives and served through a stable URL answering 302, with the same visibility check as the photo. `Cache-Control` as for previews.
- **The numbers faces are compared by are biometric data:** they are never in an API answer, a log, an audit event or an export.
- **Audit:** naming, refusing, deleting and marking by hand each write an event in the same transaction. An event names the person and the photos touched, all of which its actor saw. *(call)*
- **The archive export's sidecar** lists the confirmed people of a photo with their places, so that the family's work outlives the app. *(call)*
- **API:** additive only. The timeline and its counts and covers take a repeatable person parameter; people gain a face and a photo count; the photo's details gain its faces.

### The model

- `buffalo_l` from InsightFace's own release: only the detector (SCRFD-10GF) and the recognizer (ResNet50, WebFace600K) are used. They run with `onnxruntime-node` in the worker.
- The files are not committed. A command downloads them from the authors' release and checks a pinned SHA-256; it runs at set-up, in CI (cached) and while building the worker's image, never at run time.
- A worker without the files starts, does everything else and says so in the log; photos wait for recognition.
- The licence is named in the docs: non-commercial research only. The model sits behind an interface of its own, and its name is stored with what it computed.
- The home NAS will have 24 GB of memory or more, a small Intel processor and no graphics card. The first pass over a large archive may take long; it must not slow uploads down or take all the memory.

## Web app

- New faces lives in `feature-people`; the viewer and the filter in `feature-gallery`. Features never import each other, and both need a field that picks or adds a person: settle where it lives. The list of people for pickers is already in `web-core`; the field on documents is the pattern.
- `sk-person-avatar` gains the picture, everywhere it is used.
- Tokens only, both size modes, both themes, English and Russian. Frames must be seen on light and dark photos. Everything but drawing a frame works from the keyboard.

## How we will know it works

- **Recognition:** on photos free to use: faces found upright for every EXIF orientation, HEIC and RAW; photos of one person come together and different people do not; no face, many faces, a tiny face.
- **Privacy, never skipped:** for another member, a viewer and an owner of the family, a private photo adds nothing to groups, sizes, suggestions, counts, avatars or the filter; the same file in two hands; showing to the family and making private; another family's faces are `404`.
- **Rules:** every role on every action; two people naming one group at once; refused and deleted faces that do not return after another upload and after a change of model; undo; deleting a person; trash, restore, purge; photo to document and back.
- **Failures:** a broken photo, a worker without the model, a job stopped midway and repeated.
- **End to end, en and ru:** upload photos of two people, name one, upload another photo, confirm the suggestion, filter by the person; a viewer names a face; mark a face by hand.
- **In the browser** at 1440 and 375, light and dark, compact and large: New faces, empty, with one group and with many, an open group, a long name; the viewer with one face and with twenty; People, a card and the filter.
- **On the owner's own photos:** not a condition for merging. The owner has no test set now; how careful the grouping is gets tuned on real photos after the archive runs.

## Documents to update in the same change

- `docs/architecture/backend.md`, `authentication.md`, `frontend.md`: tables, the queue, routes, rights, privacy, the model and its licence.
- `docs/design/README.md` (glossary: face, New faces, Who is this?, Mark a person) and `components/PersonChip/README.md`.
- `CLAUDE.md`: the model command and the invariant that what one sees of faces depends only on photos one sees.
- `docs/superpowers/specs/2026-12-15-nas-deployment-design.md`: the memory, and the model in the worker's image.
- The archive roadmap: A15 settled when done.
- `openapi.json`, the API client and `schema.ts`, regenerated.

## Left to the builder

The grouping method and its thresholds, table and column names, how numbers are stored and compared fast enough for 50,000 photos, the size of crops, limits per request, route shapes, how undo works underneath, how the avatar's face is chosen, where the shared person field lives, test photos and their licences, exact wording, and the order of the work.
