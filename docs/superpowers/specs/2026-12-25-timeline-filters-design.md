# Photos: filters (A11c)

**Status:** waiting for the owner's approval.

The owner confirmed the behaviour played back to them in the conversation and picked the look from clickable mockups. Items marked *(call)* are Claude's own decisions made while writing this down.

## Why

After an import the photos spread over dozens of months by the date they were taken. Collecting them again, to show them to the family or put them in an album, is laborious. A filter leaves only what the person is working on, and the timeline, its counts, the scale and the viewer all follow it.

This is the third step for the photos page (A11 in the archive roadmap). Favorites (A11d) build on it, and photos will later have descriptions, tags and people: the filter is a set of conditions that grows.

## Goals

- Leave only one's own photos, only private ones, only recently uploaded ones, only photos or only videos, in any combination.
- Sort out an import to the end: what is dealt with leaves the filtered timeline, what remains is what is left to do.
- Adding a condition later (favorites, a person, a tag) does not rework the timeline, the viewer or the look of the page.

## Non-goals

- Filters in albums, documents and the trash.
- Search by words, descriptions, tags and people on photos (A11e and later).
- Telling one import from another. "Recently uploaded" goes by upload time, so two imports of the same day show together.
- "New to me": a photo uploaded a month ago and shown to the family today is not recent. The owner accepted this for now, since option 3 below is simpler.
- Remembering a filter between visits, or saved filters.

## Anti-goals

- Counts, the scale or the viewer's paging that disagree with the photos shown.
- A filter that is on without the page saying so: a person must never think the rest of the archive is gone.
- An action on photos the filter hides.

## Approaches

**What "recently uploaded" means**

1. **My last upload.** Exact for sorting out an import, but the server would have to start recording batches, and relatives' new photos stay out.
2. **New in the family,** including what was shown to me today. Good for following the archive, weaker for an import, and needs the date of showing to be stored.
3. **Uploaded in the last days, by anyone (picked by the owner).** With "Mine" it is nearly the first option, and nothing new is stored. The price is in the non-goals.

**How the filter looks** (the owner was shown clickable mockups of all three, also with people and tags added)

- **A. A row of buttons.** Every condition one press away, but the row always takes space above the photos, does not fit a phone, and grows with every new condition.
- **B. A Filter button with a panel (picked by the owner).** The page is clean without a filter; conditions that are on show under the heading. One press more to turn one on. New conditions become new sections of the panel.
- **C. A field with suggestions.** Best for people, tags and search, but typing is awkward for the few conditions there are now, most of all on a phone.

**Where the filtering happens** has one sensible way: on the server, in the three requests the page is made of (the month counts, the photos, the viewer's neighbours). Filtering in the browser fails because most months are not loaded, so neither the counts nor the scale could be right.

## What people see

### The panel

```
 Photos                      [ Filter 2 ] [ · ▪ ■ ]
 [ Private ✕ ] [ Uploaded in the last 24 hours ✕ ]  Clear
                             ┌───────────────────────────┐
 December 2026               │ Whose                     │
 2 photos                    │ [Mine] [Private]          │
 ▓▓▓▓ ▓▓                     │ Uploaded                  │
                             │ [24 hours] [Week] [Month] │
                             │ Type                      │
                             │ [Photos] [Videos]         │
                             │ Clear                Done │
                             └───────────────────────────┘
```

- **Filter** stands in the heading beside the tile size. With conditions on it is highlighted and shows how many.
- On a computer the panel opens under the button; on a phone (under 37.5em) it is a sheet at the bottom.
- Each section allows one choice; pressing the chosen one again takes it off. Choices apply at once, with the panel still open. Done, Esc or a click outside closes it. Esc closes only the panel.
- Conditions that are on stand under the heading, each removed by its ✕, with Clear for all of them. They stick with the heading.

| Section | Choices | Leaves |
| --- | --- | --- |
| Whose / Чьи | Mine / Мои | everything I uploaded, private or shown to the family |
| | Private / Личные | what only I see; always my own, since nobody sees another's private photos |
| Uploaded / Загружены | Last 24 hours, week, month / За сутки, неделю, месяц | what anyone uploaded in the last 24 hours, 7 or 30 days, as far as I may see it |
| Type / Тип | Photos / Фото; Videos / Видео | one kind |

- Conditions of different sections all have to hold.
- The Russian word is «Личные», as elsewhere in the interface, not «Приватные» as in the conversation and the mockups. *(call)*
- "Whose" is not offered to someone who may not upload (the viewer role). A condition that came with a link still shows and works. *(call)*
- With an empty archive and no filter there is no Filter button. *(call)*

### The filtered timeline

- The order stays: by the date taken. Months without matching photos are gone; the month counts and the scale count only matching photos. The scale hides by the same rule as now when little is left.
- A month's ring, Shift+click and Shift+arrows take only what the filter shows.
- Nothing matches: "Nothing found" with Clear filter. It is not the empty-archive message.
- **Changing the filter keeps the place** *(call)*: at the top the timeline stays at the top; elsewhere it goes to the month that was on the screen, or the nearest remaining one. Clearing the filter in August 1984 shows all of August 1984.
- Until the new counts arrive, the old photos stay on the screen. If the counts cannot be read, the page says so with Try again and shows no photos, so the photos never contradict the conditions above them. *(call)*
- While photos are selected, the conditions stay visible but cannot be changed: the selection never holds photos the filter hides, and the photos do not jump when a selection begins. *(call)*

### The address

- The filter is in the page's address, also while a photo is open. It survives a reload, opening and closing a photo, and coming back with Back.
- Changing a condition replaces the address, so one Back leaves the page instead of undoing conditions one by one. *(call)*
- **Photos** in the header opens the whole timeline, and so does Show in the message after an upload.
- Unknown or malformed conditions in an address are ignored. *(call)*
- "Mine" in a link means whoever opens it. *(call)*

### When a photo stops matching

- **In the timeline** photos shown to the family under "Private" leave at once, whether from the selection bar or on the way into an album. The counts follow. Undo brings them back.
- **In the viewer** the photo stays on the screen, and Next goes to the next matching one. Undo works as now.
- Closing the viewer on a photo that no longer matches brings the timeline to the photo Next would have shown, else to the previous one. *(call)*

### Uploading with a filter on

- New photos appear if they match. Dropping files works as now. A photo the uploader already had keeps its first upload date, so uploading it again does not make it recent. *(call)*

## Server

All additive to `/api/v1`; without the new parameters nothing changes.

- `GET /timeline`, `GET /timeline/summary` and `GET /assets/:id/neighbors` take the same optional parameters:

| Parameter | Values | Condition |
| --- | --- | --- |
| `owner` | `me` | the caller owns it |
| `visibility` | `private`, `family` | who sees it |
| `uploadedAfter` | a UTC moment, ISO 8601 with `Z` | `created_at` at or after it |
| `kind` | `photo`, `video` | its kind |

- Another value is `400 INVALID_REQUEST { field }` with the parameter's name. `month`, `cursor` and `limit` combine with them.
- The parameters are read and turned into conditions in one place, used by all three requests, on top of `visibleAssets`. A filter only narrows what the caller sees.
- `neighbors` finds the nearest matching photos on either side of the given photo, **which itself need not match**: that is what lets the viewer go on after a photo was shown to the family. A photo the caller may not see is still `404`.
- Album neighbours, the trash and documents do not change.
- No migration is planned. A filter that matches few photos walks more of the timeline index. If a request misses the time limit below on the 50,000-item archive, add an index then. *(call)*

## Web app

- **One description of the conditions** drives the panel, the conditions under the heading, the address and the request. Adding a condition adds an entry there, a server condition and texts.
- **The address is the source of truth:** `show=mine|private`, `uploaded=day|week|month`, `kind=photo|video` *(names are a call)*. The timeline's store takes the filter from it, and so does the viewer. `show=private` asks the server for `visibility=private`.
- **The moment for `uploadedAfter`** is fixed when the page opens or the condition is turned on, and shared by the timeline and the viewer over it. Otherwise the border would move between requests and the counts would stop matching the photos.
- **A change of filter** drops loaded months, the selection and any selection still loading; answers to requests made under the old filter are ignored.
- **Local changes:** after a change of who sees a photo, items that no longer match leave the store as after a deletion, and the summary is read again. An Undo reads the timeline again, since the photos are not loaded any more.
- **The viewer** passes the filter with its neighbours and forgets the cached ones when a change of visibility may have changed the order. Paging, closing, Undo and links from tiles keep the filter in the address.
- The panel's choices are keyboard-operable groups with names; opening moves the focus in, closing returns it to the button. Each ✕ says what it removes. The button's name includes the number of conditions, and "Nothing found" is announced.
- Tokens only, both size modes, both themes, English and Russian. On a phone the button may shrink to its icon and number when the heading has no room.

## Limits

On the 50,000-item demo archive, locally, for every single condition and for "Private" with "24 hours": the summary and the neighbours answer within 300 ms, as A11a required of the summary. *(call)* `pnpm db:demo` makes only one member's private photos of one upload time, so it has to vary owner, visibility and upload time for this. *(call)*

## How we will know it works

- **API:** each condition and their combination in all three requests; the counts and `ratio` match the pages; neighbours of a photo that does not match; bad values refused; another member's private photos and another family's photos appear under no filter, nor in any count.
- **Unit:** the address to conditions and back, with unknown values; the store on a change of filter, with a late answer to the old one, photos that stop matching, and Undo; the panel's single choice and Clear; keeping the place.
- **End to end, en and ru:**
  - upload photos of different years, filter Private and 24 hours, show a month to the family from the selection, see it leave, Undo;
  - the same in the viewer, then Next, then close;
  - a filter survives a reload and Back, and Photos in the header clears it;
  - nothing found, then Clear filter.
- **In the browser** at 1440 and 375, light and dark, compact and large: the panel, the sheet, all conditions on at once, selecting with a filter on, nothing found, a failed load.

## Documents to update in the same change

- `docs/architecture/backend.md`: the parameters. `docs/architecture/frontend.md`: the filter, the address, the viewer.
- `docs/design/README.md`: Filter / Фильтр, Mine / Мои and Private / Личные in the glossary; the filter leaves the "not yet described" list.
- `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`: A11c settled; "new to me" and telling imports apart deferred.
- `openapi.json` and the API client, regenerated.

## Left to the builder

File and component names, the exact wording, the icon, and how the panel and the sheet are built from Material.
