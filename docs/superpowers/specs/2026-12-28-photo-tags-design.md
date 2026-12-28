# Photos: descriptions and tags (A11g)

**Status:** written down 2026-12-28, waiting for the owner's approval.

The owner picked the approach and agreed to the behaviour played back in the conversation. Items marked *(call)* are Claude's own decisions made while writing this down.

## Why

Photos can be found by date and by person, but not by what is on them. The owner wants a search over photos (A11e), and a search needs words to look through. This step gives photos those words: a description of what is on the picture, and tags. Tags are of use at once, through the filter of the photos page.

## Goals

- Write what is on a photo or video, and tag it, without leaving the viewer.
- Tag many photos at once: nobody will tag a summer at the dacha one photo at a time.
- Leave only the photos with certain tags on the photos page.
- One set of tags for photos and documents, tidied up in one place.

## Non-goals

- Search by words: the next step (A11e).
- Changing the date or place of a photo.
- **Descriptions and keywords already inside files**, and photos described again in Lightroom and uploaded a second time (the owner, 2026-12-28). See "Words already in the files".
- A description for several photos at once.
- A mode for going through photos one after another with the field open. It can come later on top of this.
- Comments: a photo has one description, which the family shares.
- Filtering by tag inside albums and the trash.
- Descriptions of documents, which have a title and their text; deleting a tag outright, which is still done by taking it off everything.

## Anti-goals

- A word from someone else's private photo showing anywhere: in suggestions, counts, the filter, the Tags page, an error.
- Typed text lost by an arrow key, a swipe or a failed request.
- A bulk change that quietly replaces the tags photos already had.

## Approaches

1. **Only in the viewer.** The simplest, but a hundred photos are tagged one by one, and tags are of no use until there is a search.
2. **The viewer, the selection and the filter (picked by the owner).** More work; tags are useful from the first day.
3. **A mode for going through photos.** Good for a box of scans, but a screen of its own. It can be added on top of 2.

## Who may do what

The same as for documents: a family photo is described and tagged by whoever may upload (`asset:create`, member and above), a private one by its owner only. Everyone who sees a photo sees its description and tags; a viewer cannot change them.

## What people see

### In the viewer

In Information, before the people and the facts:

```
Description
  Grandpa mending the boat, the last summer on the Volga   ✎
Tags
  [Dacha] [Volga]  + tag
On this photo
  …
```

- **Description:** plain text up to 2000 characters, line breaks kept. The pencil opens a field with Save and Cancel. Saving an empty field takes the description away. With none there yet, whoever may write one sees "Add a description". *(the wording is a call)*
- **Tags:** up to 20. "+ tag" opens a field that suggests the tags already in use, on photos or documents, most used first; Enter or a comma adds. Each tag has a cross. A tag is saved the moment it is added or removed. *(call)*
- For those who may not change them, both are shown without controls, and an empty one is not shown at all. *(call)*
- **Pressing a tag** opens the photos page filtered by that tag alone. Back returns to the photo.
- **While typing**, the viewer's keys (arrows, F, Delete) belong to the field, and Esc leaves the field, not the viewer. With changed text in the field, going to another photo or closing asks first, as on a person's card. *(call)*
- If saving fails, the text stays in the field and a message says so.
- Two people editing one description: the last to save wins, as with documents. *(call)*

### Several at once

**Tags** is in the selection's More menu on the photos page and in an album, for whoever may upload. It opens a dialog:

```
Tags · 48 photos
  [Dacha ×]        on all
  [Volga ×] [+]    on 12 of 48
  + add a tag
            Cancel   Save
```

- It lists every tag the selected photos have, those on most of them first. The cross takes a tag off all of them; the plus puts it on all of them. A field adds a tag to all, with the same suggestions.
- Nothing changes until Save. What was not touched stays as it was on each photo.
- After Save the selection is cleared and a message offers **Undo**, which gives every photo exactly the tags it had. If a request fails, the photos not yet changed stay selected and a message says so. *(call)*
- When a photo would get more than 20 tags, its request changes nothing and the message says why. *(call)*
- The selected photos' own descriptions are not touched or shown.

### The filter

- The panel gets a **Tags** section after People: *(place is a call)* the tags on photos the person sees, most used first, eight of them and a search field for the rest, like People.
- Up to 10 tags; a photo must have all of them. They combine with every other condition, and the counts, the scale, years and months and the viewer's paging follow. Unlike People, tags apply to videos too.
- Each chosen tag is a condition under the heading.
- **A photo that loses a tag it is being filtered by** leaves the photos page at once with Undo offered; in the viewer it stays on the screen until the person pages on. This is what favorites do.

### The Tags page

- `/tags` lists the tags on photos and on documents alike, with both counts: "Dacha · 48 photos and videos · 3 documents". A count leads to the photos page or to Documents, filtered by the tag. *(the links are a call)*
- Renaming and merging change the tag on everything the person sees, photos and documents. Other people's private things keep theirs.
- It is reached from Documents, as now, and from the Tags section of the filter. *(call)*

### What happens to them

| Event | Description and tags |
| --- | --- |
| The owner makes the photo private | Kept, whoever wrote them; only the owner sees them |
| The photo goes to the trash and is restored | Back with the photo |
| The photo is deleted forever | Deleted |
| A photo is made a document | Tags show on the document. The description is kept, not shown, and is back when it is a photo again *(call)* |
| A document is moved to photos | Its tags show on the photo |
| Someone else uploads the same file | Their copy is its own record, with its own description and tags |

## Words already in the files

Measured on the owner's 605 photos: 44 have keywords, every one of them the name of one of two people, which Lightroom also writes to the list of people in the file; none has a description; 2 have a title, which is the file's name.

This step neither shows nor reads them. Originals are never changed, so nothing is lost, and nothing has to be prepared now: when the Lightroom step comes, the worker can read the stored originals again, with no new upload. The rule agreed for then: what was written in the archive comes first. A description from the file fills only an empty one, and keywords join the tags already there, except the names of people.

## Server

All additive to `/api/v1`. Every read and write goes through `visibleAssets`.

- **`asset.description`**, text or null. It belongs to one owner's record, not to the bytes, like other edits (`backend.md`, section 5). Tags use `tag` and `asset_tag` as they are, each link with its own spelling.
- **`PATCH /assets/:id`** `{ description }`: trimmed, up to 2000 characters; an empty text or null takes it away. Photos and videos only. Answers the details.
- **`POST /assets/tags`** `{ ids, add?, remove? }`: 1–500 ids of photos and videos, names of 1–100 characters matched in any case, up to 20 in each list, at least one name, none in both. All or nothing. It only adds and removes, so two people tagging one photo do not undo each other; the viewer uses it too, with one id. A tag already on a photo keeps its spelling. It answers what really changed, which photo gained or lost which tag in which spelling, so that Undo is exact. More than 500 photos go in several requests.
- **`POST /assets/tags/counts`** `{ ids }`: the tags on up to 500 photos the caller sees and on how many of them each is, for the dialog.
- **`GET /tags`**: `{ tags: [{ name, photos, documents }] }` over what the caller sees, most used first; `photos` counts videos too. **`POST /tags/rename`** `{ from, to }` does what `/documents/tags/rename` does, on photos and documents, and answers both counts.
- `GET /documents/tags` stays for the filter of Documents. `POST /documents/tags/rename` keeps working on documents alone and is marked deprecated; the web app no longer uses it. *(call)*
- **Details** gain `description`, `tags` and `canDescribe`. Timeline items do not: a page of 500 would carry text nobody sees.
- **`tag`** joins the filter of `/timeline`, `/timeline/summary`, `/timeline/covers` and `/assets/:id/neighbors`: repeated for each, up to 10, in any case. A tag nobody has, or only someone's private photo has, finds nothing, with no error.
- **Errors:** an id the caller cannot see, a deleted one or a document is `404 NOT_FOUND { id }`; one they may not describe `403 FORBIDDEN { id }`; more than 20 tags `409 TOO_MANY_TAGS { id }`; anything malformed `400 INVALID_REQUEST { field }`.
- **Every changed photo** gets `updated_at` bumped and an `asset.update { fields }` audit event in the same transaction. The event names the fields, not the words. *(call)* A photo that already was as asked is not changed.
- **Archive export:** the JSON beside a file gains `description`; tags are in it already.

## Web app

- The tag condition is one more entry in the one description of the filter. In the address `tag` is repeated for each tag, not joined with commas: a tag may contain one.
- The chip field with suggestions exists in the documents feature. Features never import each other, so it moves to a shared library.
- A change made in the viewer, in the dialog or by Undo shows in the panel, the filter and the suggestions without a reload.
- In a family of one nothing here speaks of private or family.
- Tokens only; both size modes, both themes, English and Russian. In Russian: Описание, Теги.

## Limits

On the 50,000-item demo archive, locally, with descriptions on some photos and tags on many: the timeline, its summary and the neighbours answer within 300 ms with a `tag`, and without one are not noticeably slower than now. `pnpm db:demo` adds tags and descriptions for this. *(call)*

## How we will know it works

- **API:** describe, change, clear; every role on a family and on a private photo; a document, a deleted photo and another family's photo refused; add and remove together, in another case, twice the same; 500 and 501 ids; the 21st tag; nothing changed when one id is refused; the answer enough to restore every photo; tags of someone's private photo absent from the suggestions, counts, filter and rename; renaming over photos and documents; one and several tags in all four timeline requests, the counts matching the pages; a photo made a document and back; the export's JSON.
- **Unit:** the filter's address with commas and other signs in a tag; the dialog's "on all", "on 12 of 48", cross and plus; keys while typing; unsaved text; Undo after more than 500 photos; a failed save.
- **End to end, en and ru:** describe and tag a photo in the viewer, press the tag, see only that photo, go back; tag a selection, filter, take the tag off, Undo; rename a tag that is on a photo and a document; a viewer sees both and has no controls.
- **In the browser** at 1440 and 375, light and dark, compact and large: the panel empty, filled, being edited, with a long description and 20 tags; the dialog with many tags; the filter's section with none, few and many; the Tags page.

## Documents to update in the same change

- `docs/architecture/backend.md`: the column, routes, filter parameter, audit event, export. `authentication.md`: who describes photos. `frontend.md`: the panel, the dialog, the condition, `/tags`.
- `docs/design/README.md`: Tag no longer says "later on photos too"; Description joins the glossary.
- `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`: A11g added and settled, before A11e, which it feeds; the rule for words already in files goes to the Lightroom item under A15.
- `openapi.json` and the API client, regenerated.

## Left to the builder

File and component names, which shared library the chip field goes to and which API module holds the tag routes, how the panel lays out as a sheet on a phone, the exact wording of messages, and indexes, if the limits need any.
