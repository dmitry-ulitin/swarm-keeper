# A17 Simpler rights: design

Approved by the owner on January 1, 2027.

Calls of ours that the owner has not decided are marked *(call)*.

## Why

The owner finds the rights tangled. A photo and an album each have their own visibility, so a family album can hold private photos, and two people see two different albums. Most special cases come from that: the question with three answers, the count "only you see these", what friends see by a link. The second knot is the viewer: a person made a viewer can no longer hide or delete even their own photos, while the screen still offers it.

## Two rules

1. **A family album holds only what the family sees.** It looks the same to everybody.
2. **What is yours is yours, whatever your role.** A role decides whether you may bring in new things and change what others brought.

## What changes

### Private photos and family albums

| When | Today | From now on |
| --- | --- | --- |
| Adding one's own private photos to a family album | Show and add / Add, keep private / Cancel | "The family will see N photos. Add them?": Add / Cancel |
| Showing a private album with private photos to the family | The same three answers | "The family will see N photos": Show / Cancel |
| Making a photo private that is in family albums | It stays there, seen by its owner alone | It leaves every family album, whoever made the album *(the owner's decision)*. First the question, with the names of the albums: "The photo will disappear from the album «Baikal»": Make private / Cancel |

- The question covers the whole selection and comes before anything has changed. Photos in no family album are made private without a question, as today.
- Undo in the message that follows shows the photos to the family again and puts them back into the albums *(call)*. Later they have to be added by hand. A viewer may not add to albums, so they get no Undo when albums were left *(call)*.
- Private albums are not touched: they hold one's own private photos and the family's, and making a photo private does not take it out of one's own private album.
- A photo that was the cover stops being it, and the album picks one by itself, as when a photo is taken out.
- The same holds wherever a photo becomes private: as a page of a private document, in the trash, and through "make private" in the invitation dialog. There the albums that can become private do so first and keep their photos *(call)*.
- Making a family album private does not hide its photos, as today. A message now says so: "The album is private now. The family still sees its photos."
- In a personal archive nothing is asked, as today. Photos added to a family album left from earlier become the family's, and the invitation dialog counts them *(call)*.

### A viewer and their own things

| | Today | From now on |
| --- | --- | --- |
| Hide, show, delete and restore own photos and documents | no | yes |
| Describe, tag and turn own photos and documents | no | yes |
| Rename, delete, hide and show own albums, take photos out of them | no | yes |
| Close the link of an own album | yes | yes |
| Upload, create albums, add photos to albums | no | no |
| Open or replace a link for friends | no | no: it lets new people in *(call)* |
| Change what others brought | no | no |

Trash appears in a viewer's menu, because what they delete goes there *(call)*.

## What stays

- Who sees private and family photos and albums, and that nobody, the owner of the archive included, sees another's private ones.
- On others' family things: names on faces by everyone; descriptions, tags, turning and adding to albums by member and up; deleting, and renaming albums, by owner and admins.
- A family album that others have added to cannot become private. Making an album private closes its link (settled on January 1, 2027).
- By the link of a private album friends see its author's own photos only: relatives' photos in it would go out without the family knowing.

## Approaches

- **A. The server keeps the rule wherever visibility or membership is written (chosen).** One function takes photos out of family albums when they become private. Adding private photos, or making private what is in albums, is refused with a code until the request says that the person has agreed. The mobile app will get the same rule for free. Costs a small migration and care with two requests at once.
- **B. Only change the questions on the screen.** Cheap, but the server would still allow the mix, and every special case would have to stay.
- **C. Drop the photo's own visibility and work it out from albums.** One notion instead of two, but a photo could not be shown to the family without an album, and the timeline, documents and faces would have to be rebuilt.

## Data and API

- A migration takes private photos out of family albums that hold them; they stay private, with tombstones. The dev database has none.
- No new tables. `POST /assets/visibility` and adding to an album get the refusals and the sign of consent; a new read tells which family albums hold the chosen photos, for the question and for Undo. `ownPrivateCount` stays in the API and is 0 for a family album.
- The `viewer` role gets `update` and `delete` of `asset` and `album`, which mean one's own records. Opening a link also takes `album:create`.

## Tests

- After any way a photo becomes private, no family album holds it; also when it is added and hidden at the same moment.
- Without consent nothing changes at all, and the refusal names only albums the caller sees.
- A viewer with own things does everything in the table and nothing else; a viewer still cannot upload.
- Another family's data stays inaccessible.
- End to end, en and ru: add private photos to a family album, hide one of them, Undo; a member made a viewer hides and deletes a photo.

## Left to the builder

The names of codes and fields, the wording, how the count over 500 photos is asked in one question, and what becomes of `SharePrivateDialog`.

Documents to update with the change: `CLAUDE.md` if an invariant changes, `authentication.md` (the matrix), `backend.md`, `frontend.md`, the roadmap.
