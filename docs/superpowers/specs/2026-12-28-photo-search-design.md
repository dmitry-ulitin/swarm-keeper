# Photo search (A11e)

**Status:** approved by the owner on 2026-12-28. Plan: `docs/superpowers/plans/2026-12-28-photo-search.md`.

The owner picked the approach and what is searched. Items marked *(call)* are Claude's own decisions made while writing this down.

## Why

One remembers a picture or an event, but not when it was. The photos page goes by date, and its filter needs one to open a panel and pick from lists. A search takes the words one has in mind and leaves the photos they fit. A11g gave photos the words.

## Goals

- Type a few words on the photos page and see the photos and videos they fit.
- Search descriptions, tags, the names of people on photos, and the titles of albums (the owner's idea).
- Words may be found in different places: "grandma dacha" finds a photo with Grandma's face in the album "Dacha".
- Everything the photos page can do goes on working on what was found.

## Non-goals

- Dates in words ("summer 2019"): not needed for now (the owner, 2026-12-28). A year written in a title or a description is found as any word is.
- Names of places: when places are worked on (the owner).
- Documents: they have a search of their own (the owner). It is not changed here.
- File names, which are camera numbers.
- Showing why a photo was found, suggestions while typing, forgiving typos, and searching by what is seen on the picture. Suggestions can be added on top of this later.
- A search inside an album or the trash.

## Anti-goals

- The title of somebody else's private album, or anything else the person may not see, showing through what is found.
- A search for Victor that brings Victoria.

## Approaches

1. **A field on the photos page (picked by the owner).** What does not fit leaves the timeline, as with the filter. The shortest way from a word to a photo, on top of a finished page. It does not say why a photo was found.
2. **A field with suggestions** ("Album Dacha · 79", "Tag Dacha · 48"), each of which becomes a condition. More exact, but a step for every word, and "grandma dacha" cannot be typed in one go.
3. **A page of its own**, albums and people first, then photos by relevance. It would lack the scale, the filter, years and months, or need them built again; and for short texts relevance says little more than the date.

## What people see

```
Photos  [🔍 grandma dacha      ×]  [Filter]  [· ▪ ■]   [Years|Months|All]
[ Favorites only × ]  Clear
July 2019
12 photos
[▇▇][▇▇▇][▇▇]
```

- **The field** stands in the heading, on All photos, Years and Months alike, for everyone, viewers too. Its hint names what is searched: "Description, tag, person, album". It is there whenever the filter is. *(call)*
- **On a phone** there is no room for it: a magnifier button opens it in a row of its own, which stays while there is text in it. *(call)*
- **What is found** shows a moment after typing stops, newest first, without Enter. The counts, the scale, years and months, the viewer's arrows, selecting and downloading go by it. The text is changed as often as one likes, and the page never goes blank in between.
- **With the filter:** both must hold. The filter's Clear leaves the search, and the cross in the field leaves the filter. *(call)*
- **The address** holds the text (`/?q=…`), so a reload, the viewer and a link keep it. Typing does not fill the history: Back leaves the page, as with the filter. Photos in the header clears everything.
- **Nothing found:** "Nothing found for “…”", with a button that clears the search and, when there is one, the filter. *(call)*
- **Selecting:** a changed search clears the selection, as a changed filter does; while selecting, the field cannot be changed.
- **Esc** in the field clears it. *(call)*
- **What changes under a search:** when tags, a description, a name on a face or an album of photos is changed from the page or the viewer, what is found is read again, and photos that no longer fit leave. In the viewer the photo stays on the screen until one goes on, as under the filter. *(call)*

## How words are matched

- Every word must be found, each of them anywhere: the description, a tag, a person on the photo, an album it is in. Their order does not matter.
- Case and signs do not matter, and `ё` is `е`. One-letter words are left out, and so are little words ("на", "в", "the") when there are others. At most 100 characters and 8 words, as in Documents.
- **In descriptions, tags and albums** a word is found in its other forms ("дачи" finds "Дача", "photos" finds "photo") and by its beginning ("дач", "велос"). *(call)*
- **People** are found by the shown name, first, middle and last name and the name at birth, as written on the card, not by the note or contacts. A whole name goes before a beginning: when somebody is called Виктор, "Виктор" does not bring Виктория, and "Иван" does not bring every Иванов; "Вик" brings both. *(call)*
  - Names are not found in other forms: "Оли" does not find Оля. The word forms PostgreSQL knows are made for ordinary words, and in names they mix people up: Виктор with Виктория, Оля with Олеся, Александр with Александра.
- Only confirmed names count, not suggestions, as in the filter by people. Videos have no faces and are found by the rest.
- An album's title brings all its photos, also those that do not show what the title says.
- Known gaps, accepted: some forms are missed ("бабушек" does not find "бабушка"), and "Оля" does not find "Ольга" unless the card has both.

## What stays private

- Only what the caller may see on the photos page is ever found.
- An album counts only if the caller may see it: the family's, or their own private one. A family photo somebody else has put in a private album is not found by that album's title, and nothing hints at it. The albums of a member who left are hidden, and do not count.

## Server

Additive to `/api/v1`: a parameter `q` of `/timeline`, `/timeline/summary`, `/timeline/covers` and `/assets/:id/neighbors`, one more condition of the filter they share. It is trimmed; longer than 100 characters, with a NUL in it, or given twice is `400 INVALID_REQUEST { field: "q" }`. A text without a word in it, empty or signs only, limits nothing.

## Limits

On the 50,000-item demo archive, locally: each of the four requests answers within 300 ms with a `q`, also with 8 words, a word found on most photos and a word found nowhere. Without `q` they are not slower than now. A trial on 50,000 rows showed that descriptions must be kept prepared for searching: 8 ms against 117 ms when each is worked out on the way.

## How we will know it works

- **API:** a word in each of the four places, and two words in different ones; forms and beginnings; Виктор and Виктория, Иван and Иванов; little words, one letter, signs, `ё`; somebody else's private album, private photo and hidden album, and another family; a suggested name; a document that was once a photo; `q` with every other condition; counts that match the pages; a renamed album, tag and person found by the new word at once and not by the old.
- **Unit:** the address, typing fast with answers out of order, the cross, Esc, nothing found, the selection, a photo that stops fitting.
- **End to end, en and ru:** find by a person and an album together, open a photo, page with the arrows, close and still see the search; reload; clear.
- **In the browser** at 1440 and 375, light and dark, compact and large: empty, filled, a long text, nothing found, with a filter on, while selecting, on all three levels.

## Documents to update in the same change

- `docs/architecture/backend.md`: the parameter, the matching, what is stored. `frontend.md`: the field; `/search` leaves the table of routes, since the search lives on the photos page. `i18n.md`: its line on search describes columns that do not exist.
- `docs/design/README.md`: Search joins the glossary (Поиск).
- The roadmap: A11e settled, with what is deferred.
- `openapi.json` and the API client, regenerated.

## Left to the builder

How the words are looked up and what is indexed, as long as the limits hold; the delay before a search; the exact breakpoints; names of files and components.
