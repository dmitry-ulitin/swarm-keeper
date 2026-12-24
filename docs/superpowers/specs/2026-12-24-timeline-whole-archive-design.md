# Timeline: the whole archive (A11a)

**Status:** written 2026-12-24, waiting for the owner's approval.

Items marked *(call)* are Claude's own decisions, not something the owner was asked about. The behaviour under "What people see" was played back to the owner, who confirmed it.

## Why

The timeline is one list, newest first, loaded 200 photos at a time. The only way to an old photo is to scroll through everything newer, and every tile scrolled past stays on the page, so a big archive slows down. A family archive holds decades: scans from 1978 matter as much as last month's phone photos.

This is the first of five steps for the photos page (A11 in the archive roadmap). It goes first because selection, filters and favorites build on how the timeline loads and renders photos.

## Goals

- Reach any year or month of the archive in one movement, and always see where in the archive you are.
- Scrolling, opening and jumping stay smooth with 50,000 photos and videos, on a computer and on a phone.
- Photos on the screen never move because something above them loaded.

## Non-goals

- Range selection, selecting a month, arrow keys between tiles (A11b); filters (A11c); favorites (A11d); search (A11e).
- An overview of years and months with one tile per group, as in iOS Photos. The owner wants it later: it becomes step A11f. Loading by month suits it.
- The scale or rendering only visible tiles in albums and the trash. They keep loading page by page.
- Keeping the place in the timeline after a page reload or a visit to another section. *(call)*

## Anti-goals

- Old years with a dozen scans squeezed into a point nobody can hit.
- Two different scrollbars side by side.
- Loading every month the scale passes over.

## Approaches

**How the page knows the size of what is not loaded yet**

- **By month (picked by the owner).** The page gets the list of months with their counts and the sum of their photos' proportions, and estimates each month's height. A month's photos load when it comes near the screen. Opening costs about the same for any archive. The price: heights are approximate until a month loads, and correcting them must not move what is on the screen.
- **A short record of every photo at once.** Exact layout from the start and simple range selection, but several megabytes for 50,000 photos, read again after every upload.
- **Reopen the timeline from a chosen date.** The least server work, but the scroll position says nothing about the place in the archive and changes as pages load.

**How to reach a year** (the owner was shown clickable mockups of all three)

- **A scale along the edge (picked by the owner, for the computer and the phone).** One movement, and the place in the archive is always visible.
- **A list of years** of equal size, the current one opened by month. Wider, and a long list scrolls by itself.
- **A date button** that opens a calendar of the archive. The timeline stays clean, but every jump takes two steps.

## What people see

### The scale

- **On a computer** it runs along the right edge under the sticky heading, for the full height of the window, and replaces the browser's scrollbar on this page.
  - Years are labelled from the newest at the top to the oldest at the bottom. The more photos a year has, the longer it is, but each year gets at least the height of its label. Dots mark months where there is room.
  - A mark shows the current place, and the current year is highlighted.
  - Hovering or dragging shows a bubble with the month and its counts ("July 2009 · 214 photos"). A click or a drag goes there.
- **On a phone** (under 37.5em) there is a handle at the edge instead. It appears when the page scrolls and fades about 2 s after scrolling stops. Dragging it shows the same bubble. A hidden handle does not catch taps meant for tiles.
- **Keyboard:** the scale is one tab stop. Down and Up go to the next older and newer month, Page Down and Page Up by a year, Home to the newest month and End to the oldest.
- It is hidden when the timeline is short: fewer than two months, or less than two screens tall. *(call)*
- It stays while photos are being selected.

### Loading

- Months not loaded yet show grey placeholder tiles under their real heading and counts.
- While the scale is dragged, only placeholders show. Photos load where the person stops.
- A month that fails to load shows an error with Retry in its own place. The rest of the timeline keeps working, and a failed month is not retried by itself.
- When a month loads and its real height replaces the estimate, the photos on the screen stay where they are.

### Coming back

- Closing the viewer brings the timeline to the photo shown last, and focus goes to its tile. If the tile is already fully visible, nothing scrolls. This also holds for a viewer opened from a link. Today the timeline stays where the viewer was opened.
- The place is kept after an upload, an Undo, a change of tile size and a change of window width.
- A selection survives jumps, however far.

## Server

Both changes are additive; the native app can keep walking the timeline by cursor.

- `GET /api/v1/timeline/summary`: each month gains `ratio`, the sum over its items of `width / height` as displayed, each at most 4, and 1 when a size is missing. This is the rule `justify` uses in the web app.
- `GET /api/v1/timeline?month=YYYY-MM`: only that month, in the same order and shape, combined with `cursor` and `limit`; `nextCursor` is null at the end of the month. A malformed month is `400 INVALID_REQUEST { field: "month" }`; a month with nothing in it is an empty page.
  - The month is a range on `sort_at` (from its first moment up to the next month's), so the existing index `asset_family_timeline_idx` serves it. No migration.
  - Visibility goes through the same `visibleAssets` query, so other people's private photos stay out of the items, the counts and `ratio`.
- Regenerate `openapi.json` and the API client in the same change.

## Web app

What the parts must do; their names and split are the builder's.

### State

- The store holds the months from the summary and, for each month, its items and whether it is unloaded, loading, loaded or failed. A month reads in pages of 500 until complete; what is still missing of it keeps an estimated height.
- Loaded items stay in memory; only the rendered tiles are limited. *(call)*
- The selection keeps the items themselves, not only ids: what may be done with a selection must not depend on which months are loaded.
- At most three months load at a time. A month still waiting is dropped when it is no longer near the screen. *(call)*
- **Refresh** (an upload, an Undo): re-read the summary, re-read the months near the screen, and mark the other loaded months stale, to be re-read when next near the screen. Until then they show what they had. Months that vanished from the summary go away.
- **Processing tiles** are polled as today. When an item's date moves it to another month, it leaves the old one, joins the new one if that is loaded, and the summary is re-read. An item is never shown twice: the latest answer wins.

### Layout and rendering

- A loaded month is laid out by `justify`, unchanged. An unloaded month's height is estimated from `ratio`, its count, the row height, the gap and the container width. The estimate should allow for `justify` shrinking a full row slightly to fit.
- Only rows within about one screen above and below the visible area are rendered. The height of everything else is reserved, so the page is as tall as the whole archive.
- A row that holds the focus stays rendered until the focus leaves it.
- **Holding the place:** the first visible tile (or, over placeholders, the month and the fraction of it) is the anchor. Any change of heights above it is compensated in the same frame, and the browser's own scroll anchoring is off on this page. This replaces `holdPlace` in the timeline; albums keep using it.
- `loadNearEnd` and the "Load more" button leave the timeline; albums and the trash keep them.
- The months within about one screen of the visible area load as the page scrolls. During a drag of the scale loading waits until it has rested for about 150 ms.

### The scale

- Its geometry is a pure function: months with counts and an available height in, positions out, and back from a position to a month and a fraction. When even the minimum heights do not fit, years share the height equally and labels that would overlap are left out.
- The scale takes width from the tiles, which changes the layout's height. Whether it shows is therefore decided from the layout without it, or it could flicker on and off at the threshold.
- For assistive technology it is a vertical slider whose value text is the month in words; month names come from `Intl`.
- The browser's scrollbar and the space kept for it are removed only while the scale shows, and come back when leaving the page. Opening the viewer must not change the width of the rows.
- Sizes come from the design tokens. The handle is at least `hit-target-touch`. Large mode enlarges the labels, and with them the minimum height of a year. Animations respect `prefers-reduced-motion`.

### The viewer

- On closing, the viewer tells the timeline which asset it showed last. If the asset's month is not known from loaded items, `GET /assets/:id` gives its `sortAt`. The timeline loads that month, scrolls to the tile and focuses it. If the photo is no longer there, the timeline stays where it is.

## Limits and risks

- **Very tall pages.** Browsers cap an element's height at roughly 17 to 33 million pixels. By estimate, 50,000 photos at the Large size on a phone take about 13 million. Well beyond 50,000 the page would need compressed scrolling, which is not part of this step.
- **Momentum scrolling on iOS** can stop when the page corrects its position. Loading a screen ahead keeps corrections rare; check it on a real iPhone, since Chromium at a phone's width does not show it.
- **Very large months.** A month of several thousand photos loads in several requests, in order, so a jump into its middle shows placeholders a little longer.

## Tests and checks

- **API:** `month` returns exactly that month, including its first and last millisecond; it pages with a cursor; a malformed value is refused; `ratio` covers wide, missing and rotated sizes; another member's private photos and another family's photos affect neither the items, the counts nor `ratio`; the query plan uses the timeline index.
- **Unit (Vitest):** the height estimate against `justify` on mixed proportions; the scale's geometry (minimum heights, too many years, one month, position and back); the store (loading, a failure and Retry, dropping months out of range, refresh and stale months, an item changing month, a selection outliving its month); which rows are rendered for a scroll position.
- **End to end (en and ru):** jump to an old year by the scale and open a photo; page in the viewer to another month, close it and land on that photo; a failed month recovers with Retry; the scale works from the keyboard; the place survives an upload.
- **Synthetic archive:** a development script fills a local family with 50,000 items over several decades, uneven by year, with working previews. It refuses to run in production.
- **Done when,** on that archive in Chromium at 1440px and 375px *(the numbers are a call)*:
  - the summary answers within 300 ms locally;
  - a jump shows headings and placeholders at once, and photos within a second;
  - the number of rendered tiles depends on the screen, not on the archive;
  - scrolling causes no main-thread task longer than 100 ms.
- The UI verification from `CLAUDE.md` in both themes and both interface sizes, at 1440px and 375px: loading, a failed month, empty, a short timeline without the scale, selecting.

## Documents to update in the same change

- `docs/architecture/backend.md`: the timeline contract (`month`, `ratio`).
- `docs/architecture/frontend.md`: layout, grouping, the viewer's return, and the note that virtual scrolling and the year scrubber come later.
- `docs/design/README.md`: "Timeline scale / Шкала ленты" in the glossary, and the scrubber leaves the "not yet described" list.
- `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`: A11a settled, A11f added.

## Left to the builder

File and component names, how rows are positioned, how the scroll is observed, the exact margins and delays, the look of the scale's dots and mark within the design tokens.
