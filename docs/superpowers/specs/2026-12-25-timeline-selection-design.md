# Photos: selection and keyboard (A11b)

**Status:** approved 2026-12-25.

The owner confirmed the behaviour described to them in the conversation. Items marked *(call)* are Claude's own decisions made while writing this down.

## Why

Photos are selected one tile at a time, and the keyboard stops twice on every tile. Nobody can sort a month of 300 photos that way, let alone the result of a large import. After this step a person selects a range or a whole month in two actions, and can go through photos and select them without a mouse.

It is the second step for the photos page (A11 in the archive roadmap) and builds on loading by month (A11a).

## Goals

- Select everything between two photos, and a whole month, on the timeline; the same where it makes sense in albums and the trash.
- Move between tiles with the arrow keys, and select, open and delete from the keyboard.
- The keyboard never loses its place because tiles moved.

## Non-goals

- Selecting by dragging a finger over tiles on phones. The owner left it out for now: it is easy to confuse with scrolling and must be tried on a real phone. Phones get the month's ring and single taps.
- Selecting the whole archive at once: too easy to delete everything by accident.
- Taking a range out of the selection with Shift+click. *(call)*
- Loading or rendering albums and the trash by month: they keep loading page by page.

## Anti-goals

- A selection that quietly lacks photos because they were not loaded.
- An action that runs on half a selection while the rest is still loading.
- One press of Esc that closes a dialog and also throws away the selection behind it.

## Approaches

**How a range or a month that is not loaded gets selected**

- **Load the months it needs (chosen).** The page already reads whole months, three at a time. The months in between are read the same way, and the selection is made when they are all there. No server change, and every selected photo is known: who may delete it, who sees it. The price: a range over ten years takes seconds and is shown as progress.
- **A server request for the ids between two photos.** Faster for huge ranges, but a second way to describe the same order, and it still has to return the rights to each photo.
- **Send the range itself with each action.** No limit on size, but every action (delete, hide, add to album, download) needs a new form, and the person cannot take one photo out of it.

**Arrow keys** have one sensible way: one tile at a time is a tab stop and the arrows move it. Keeping every tile a tab stop is what makes the page unusable now.

## What people see

### Shift+click

- Adds every photo from the last one selected to this one, both included, in the order they are shown. It never takes photos out.
- The photo clicked becomes the start of the next range. *(call)*
- With nothing selected, it selects this one photo. *(call)* It never opens a new window or marks text.
- On the ring of a tile it does the same as on the tile.
- It works on the timeline, in albums and in the trash.

### A whole month

```
(✓) July 2024
    214 photos
```

- A ring before the month's name selects the whole month. Pressed again on a month that is wholly selected, it takes the month out. On a partly selected month it selects the rest, and shows a dash instead of a check.
- With a mouse it shows while the pointer is over the month's heading or the focus is on it, and on every month once something is selected. On touch screens it shows only while selecting.
- It does not change the height of the heading.
- In the trash each day of deletion has the same ring.
- An album has no months: **Select all** is in the album's menu and in the selection bar's More menu. *(call: both places)*
- After a month is selected, a range starts from its first photo. *(call)*

### While photos are being loaded for a selection

- The selection bar says that photos are still being selected and offers Cancel. The count stays as it was until the whole range is in, then changes once. Until then Cancel stands in place of the actions: on a phone there is no room for both. *(call)*
- With nothing selected before, the bar appears at once for the same purpose. *(call)*
- Cancel, or Esc, stops it and leaves the selection as it was before.
- If a month cannot be read, nothing is added, the earlier selection stays, and a message says so. *(call)*
- Another selecting action takes the place of the one still loading. *(call)*

### Keyboard

| Key | What it does |
| --- | --- |
| Tab | Enters the photos once: on the tile that had the focus last if it is still shown, else on the first one on the screen. The next Tab leaves them |
| Shift+Tab from a tile | Goes to the ring of that tile's month or day *(call)* |
| ← → | The previous and next photo, on into the next row and month |
| ↑ ↓ | The nearest tile in the row above or below, also in another month. Several presses keep to one column |
| Enter | Opens the photo, also while selecting |
| Space | Selects the photo or takes it out |
| Shift+arrows | Selects from the photo where Shift was pressed to the new one; going back takes out what this stretch had added |
| Delete, Backspace | Moves the selection to the trash, with the same question as now; nothing without a selection. In the trash it deletes forever, asking as now. Backspace is the Delete key of a Mac *(call)* |
| Esc | One thing at a time: closes the open menu, dialog or photo; else stops a selection still loading; else clears the selection |

- The page scrolls just enough to show the whole tile under the sticky heading.
- At the edge of a month still loading, the focus stays and the page scrolls on, so the month loads and the next press goes there. *(call)*
- In the trash, tiles do not open: the focus is on the tile's ring, and Enter does the same as Space. *(call)*
- Ctrl+click and Cmd+click are the browser's own: a new tab. *(call)*
- **The focus stays** on its photo when the photo moves to another row. If the photo is gone, the focus goes to the next one, or to the previous one at the end.
- Opening a photo while selecting and closing it again keeps the selection.

### Large selections

- Delete, hide, add to album and restore already go in requests of 500.
- A ZIP holds up to 5000 files. For more selected photos the server now answers `EXPORT_TOO_LARGE` instead of a general error, so the dialog says how many are allowed. *(call: found while designing)*

## Constraints

- No route is added and no schema changes. English and Russian texts. Tokens only.
- Selected means selected by id with what is known of the photo; a photo deleted by someone else still leaves the selection when its month is read again.
- With 50,000 photos and 10,000 selected, selecting one more tile and moving the focus stay under 100 ms.
- Screen readers: the rings are buttons with names ("Select July 2024") and a pressed, not pressed or mixed state; the count is announced as now. Tiles stay links.

## Left to the builder

- How the arrow keys and the ranges are shared between the three pages. Features do not import each other, so what the trash needs belongs in a shared web library.
- The exact wording of the progress and failure texts.

## How we will know it works

- Unit tests: ranges in both directions, across months not loaded, cancelled, failed, and overtaken by a reload; the month's three states; neighbours in all four directions, across rows and months; the focus after a reflow and a deletion.
- End to end, in en and ru: Shift+click from one year to another; a whole month; keyboard only from Tab to a deleted selection; an album's Select all; a day in the trash.
- In the browser at 1440 and 375, light and dark, compact and large: the ring in all states, the bar while loading.
