# Photos: overview by year and month (A11f)

**Status:** approved 2026-12-25.

The owner picked the levels, the look of the tiles and the way covers are chosen, and confirmed the behaviour described to them in the conversation. Items marked *(call)* are Claude's own decisions made while writing this down.

## Why

The timeline's scale goes to any month, but only for someone who remembers the date. The overview shows a picture for every year and month, so a person finds an event by how it looked, or just leafs through the past.

It is a step for the photos page (A11 in the archive roadmap) and builds on the month summary (A11a) and the filters (A11c, A11d).

## Goals

- See the whole archive as a few dozen pictures, and reach any month's photos in two presses.
- A cover that helps recognise the time, without anyone picking it.
- Going back always returns to where the person was.

## Non-goals

- Picking a cover by hand: a star on a photo does that.
- Selecting, deleting or downloading from the overview. It is for finding the way only.
- Recognising good pictures or what is on them.
- An overview in albums, documents or the trash.

## Anti-goals

- A cover showing a photo the person may not see, or one the filter leaves out.
- A slower timeline: opening it must not wait for covers.
- More weight in the timeline page, already the most complex in the app.

## Approaches

**How the levels are arranged**

- **Years | Months | All photos, as in iOS Photos (picked by the owner).** Forty years are a few dozen tiles; two presses from a year to its photos.
- **One page of months under year headings.** One press, but a long scroll in a big archive.

**What a tile looks like** (the owner was shown clickable mockups of all three)

- **Small squares with the caption below (picked by the owner).** Like the album cards; the most years and months on a screen.
- **Large photos with the caption on them.** Pleasant to leaf through, but few fit, and a poor cover is conspicuous.
- **Three photos on a tile.** Easier to recognise, but busy, and tiny on a phone.

**Who picks the covers**

- **The server, for all years and months at once, when the overview opens (picked by the owner).** Always agrees with the filter, the favorites and the rights; nothing is stored and there is no migration. The price is a pass over the whole archive: a simplified query over 50,000 synthetic rows took about 0.1 s.
- **The server, tile by tile as they come on the screen.** Small queries, but dozens of requests while scrolling and covers that lag behind.
- **Covers stored in advance.** Fastest to open, but separate for every person and every set of conditions, to be updated after every upload, deletion and star; a mistake there could show a photo that has become private.

## What people see

```
Photos  [Filter]                    ( Years | Months | All photos )

2021
┌────────┐ ┌────────┐ ┌────────┐
│        │ │        │ │        │
└────────┘ └────────┘ └────────┘
December   August     June
90 photos  160 photos 70 photos
```

### Levels

- The Photos section opens on All photos, as today. The switch is in the heading; on a phone (under 37.5em) it is a row of its own below it.
- **Years:** one tile per year. A press opens Months at that year.
- **Months:** tiles under year headings. A press opens the timeline at that month.
- Newest first, as in the timeline. Years and months with nothing in them are not shown.
- A caption is the year or the month's name, then the counts, worded as in the timeline's month headings.
- Going from the timeline to Months shows the month that was on the screen, and to Years its year; from Months to Years, the year that was on the screen. *(the last two are a call)*
- With only one month in the archive there is no switch. This goes by the archive without the filter *(call)*, or a condition could take the switch away while the person is on Months. Someone who opens Years or Months by a link always has it, or they could not leave.
- While photos are selected, the selection bar stands in for the heading, and the switch with it, as today.
- The tile size switch and the scale are not shown on Years and Months.

### Back and reload

- The level is in the address, next to the filter's conditions, so it survives a reload and can be linked to.
- Every press on a tile or the switch is a step in the browser's history. Back returns to the level and the place the person left. This also holds after a visit to another section, such as Albums. *(call)*

### The filter

- The Filter button and the row of conditions are the same on all levels, and the conditions stay when the level changes. Counts, covers and the list of years and months follow them.
- When nothing matches, the message and the button that clears the filter are those of the timeline.

### Covers

For each year and each month, among the photos and videos the person sees that match the filter and have a preview:

1. their own favorites; if there are none,
2. photos taken with a camera or a phone (the file names the camera); if there are none,
3. any photo; if there are none,
4. a video.

Within the group found, the cover comes from the day with the most photos and videos of that period, and is the middle one of that day's group in time. *(the middle one is a call)* With equal days, the later one. *(call)* The same archive always gives the same cover.

A period whose files have no preview yet shows the photo icon on a plain square, as an album without a cover does.

### States

- **Loading:** the counts come from the summary, so tiles with captions show first and covers appear when they arrive.
- **Covers failed:** tiles keep their icon and still work; a note offers Retry. *(call)*
- **Summary failed, empty archive:** the same messages as in the timeline.
- Files dropped on the overview upload as on the timeline. *(call)*

### Keyboard and assistive technology

- The switch is a group of three with the current level marked.
- Tiles are ordinary links in the order shown, each named by its period and counts; the cover is decorative. *(call)* Year headings are real headings, to jump by.

## Server

One additive route; no migration.

- `GET /api/v1/timeline/covers`, with the same filter parameters as `/timeline/summary`, answers `{ years: [{ year, assetId }], months: [{ month, assetId }] }`, newest first. A period without a usable preview is left out.
- It reads through `matchingAssets`, so rights and the filter are applied in the same one place as for the timeline.
- Pictures come from the existing `/assets/:id/thumb?size=512`.
- Regenerate `openapi.json` and the API client in the same change.

## Web app

- Years and Months are a screen of their own in the gallery feature, not part of the timeline page. Heading, filter and conditions are shared rather than copied: what the timeline page has for them moves to where both can use it.
- The timeline learns to open at a given month. It uses its existing way of jumping there, including for the last months that are too short to reach the top.
- The shell treats the new addresses as the Photos section, at full window width.
- The grid and the cards follow the album cards' tokens; sizes, colours and names of months come from tokens and `Intl` as everywhere.
- Covers load lazily. A few hundred plain tiles need no virtual rendering. *(call)*

## Limits

- A burst of screenshots saved by a camera app or scans without camera data are told apart only by the file's metadata, so a poor cover is possible. A star on another photo fixes it for that person.
- The cost of the covers grows with the archive. If the real query proves too slow well beyond 50,000 files, choosing tile by tile is the way out, without a change in what people see.

## Tests and checks

- **API:** each step of the cover order, the busiest day, the tie, the middle photo; another member's private photo is never a cover, nor does another member's star count; every filter condition; documents, the trash and files without a preview are left out; another family's data; a malformed parameter is refused.
- **Unit (Vitest):** grouping by year, captions, the states above, the switch hidden for one month, the address for each level with and without conditions.
- **End to end (en and ru):** Years → a year → a month → its photos, and Back all the way; a condition kept across the levels; from the timeline to Months at the month on the screen; a reload on Months.
- **On the synthetic archive** (`pnpm db:demo`, 50,000 items, in a throwaway database, never the owner's family): covers answer within 500 ms locally *(call)*, and the timeline opens as fast as before.
- The UI verification from `CLAUDE.md` in both themes and both interface sizes at 1440px and 375px: years, months, loading, covers failed, nothing matches, a period without a preview.

## Documents to update in the same change

- `docs/architecture/backend.md`: the covers route and rule.
- `docs/architecture/frontend.md`: the addresses, the overview screen, the timeline opening at a month.
- `docs/design/README.md`: "Years · Months · All photos / Годы · Месяцы · Все фото" in the glossary.
- `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`: A11f settled.

## Left to the builder

The addresses themselves, how the place travels between the levels and in the history, file and component names, how the shared heading is split, the exact card width.
