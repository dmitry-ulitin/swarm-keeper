# Photos: favorites (A11d)

**Status:** waiting for the owner's approval.

The owner picked where favorites are looked at and how a tile is starred, and raised nothing against the rest of the behaviour played back to them. Items marked *(call)* are Claude's own decisions made while writing this down.

## Why

Out of many similar shots a person wants to get back to the best ones quickly: to show them, download them or make an album. A star marks such a photo, and a filter leaves only the marked ones. (This purpose is our reading; the owner did not object to it.)

This is the fourth step for the photos page (A11 in the archive roadmap). It builds on the filters (A11c).

## Goals

- Mark a photo or video as a favorite in one press, on the timeline, in an album and in the viewer, or several at once.
- See only one's favorites, together with the other conditions of the filter.
- Every member has their own favorites, viewers included. Nobody learns what another member marked.

## Non-goals

- A favorites page or menu item of its own.
- Favorites on documents, albums or people; a filter in albums.
- Shared favorites, counts of stars, "what the family likes".
- Favorites in the archive export's sidecar files. *(call)*
- The personal archive for a family of one (A12 in the roadmap), except for what is said under "For A12".

## Anti-goals

- A star set by accident, above all by a finger while scrolling a phone.
- A star that opens a photo its owner has hidden, or tells anyone that it exists.
- A star that waits for the server before it shows.

## Approaches

**Where favorites are looked at**

1. **A condition in the filter (picked by the owner).** Combines with the others, and the counts, the scale and the viewer's paging follow. Two presses to open.
2. **A page in the menu.** One press and easier to notice, but the menu gets tighter, most of all on a phone, and the page nearly repeats Photos. `frontend.md` planned `/favorites` before there were filters; that row goes.

**How a tile is starred**

1. **By pressing the star on the tile (picked by the owner).** Quick for going through fifty similar shots. There is no hover on a touch screen and a small star would catch stray taps, so there the tile only shows the mark.
2. **Only in the viewer and through a selection.** Nothing to press by mistake, but each shot has to be opened or selected.

## What people see

### On a tile

```
 plain           pointer over it   favorite and private
 ┌──────────┐    ┌──────────┐      ┌──────────┐
 │          │    │ ○      ☆ │      │      🔒 ★ │
 │          │    │          │      │          │
 └──────────┘    └──────────┘      └──────────┘
```

- A favorite has an amber star in the top right corner. The lock of a private photo stands beside it, further from the edge, so the star is always in the same place.
- With a mouse, an outlined star appears on any tile under the pointer. Pressing it marks the photo or takes the mark off, and does not open the photo.
- On a touch screen the star is only a mark: a tap on it opens the photo like the rest of the tile.
- While photos are being selected the star is only a mark too, since a press on a tile selects then. *(call)*
- The keyboard: F on the focused tile. The star is not one more Tab stop. *(call)*
- A tile without a preview yet can be starred as well. *(call)*
- The same in albums. In the trash and on documents there are no stars.

### In the viewer

- A star in the top bar, always in sight, on a phone too: outlined, or filled amber for a favorite. F does the same.

### Several at once

- **Add to favorites** is in the selection's More menu, on every screen: the bar has no room for a third labelled action. When everything selected is a favorite already, it says **Remove from favorites**. *(the place is a call)*
- After it the selection is cleared, as after Show to family. If a request fails, what is not marked yet stays selected. *(call)*

### The Favorites condition

- The filter's panel gets a section of its own, first in the panel: **Favorites / Избранное**, with one choice, **Favorites only / Только избранное**. Everyone has it, viewers too. *(place and wording are a call)*
- Under the heading the condition reads **Favorites / Избранное**.
- It combines with the others: favorite videos, favorites of my own.
- In a link it means the favorites of whoever opens it. *(call)*
- Nothing marked yet: the usual "Nothing found" with Clear filter. *(call)*

**A photo that loses its star under this condition** leaves the timeline at once, and a message offers Undo. In the viewer it stays on the screen until the person pages on, and Next goes to the next favorite. Closing the viewer on it goes where A11c settled: to the photo Next would have shown, else to the previous one. Without the condition there is no message: pressing the star again is the undo. *(the last is a call)*

### When something fails

The star changes at once. If the server refuses or cannot be reached, it goes back and a message says so.

### What happens to a star

| Event | The star |
| --- | --- |
| The owner hides the photo from the family | Gone from everyone else's favorites together with the photo; back when it is shown again |
| The photo goes to the trash and is restored | Back with the photo |
| The photo is deleted forever | Deleted |
| A photo is made a document and a photo again | Kept, not shown on the document *(call)* |
| The member leaves the family and returns | Kept *(call)* |
| The account is deleted | Deleted |

## Server

All additive to `/api/v1`.

- **Table `favorite`:** `family_id`, `user_id`, `asset_id`, `marked`, `updated_at`; one row per user and asset; removed with the asset or the user; under RLS like every archive table. Taking a star off sets `marked` to false instead of deleting the row, so that the native app's sync (A9) can learn of it without a tombstone, which the whole family would see. *(call)*
- **`POST /assets/favorite`** takes `{ ids, favorite }` (1–500 ids, a boolean) and answers `{ changed }`. It needs only `asset:read`: every role marks its own. All or nothing, like `POST /assets/visibility`: an id the caller cannot see, a deleted one or a document is `404 NOT_FOUND { id }`. More than 500 selected photos go in several requests.
- **Items and details** of photos and videos carry `favorite`, about the caller only.
- **`GET /timeline`, `/timeline/summary` and `/assets/:id/neighbors`** take `favorite=true`, beside the parameters of A11c and by the same rules; another value is `400 INVALID_REQUEST { field: "favorite" }`.
- Every read and write goes through the photos the caller may see and names the caller. No answer, count or error tells about another member's stars.
- **No audit event:** the audit log is about the family's archive, and what someone likes is their own business. *(call)*
- `asset.updated_at` does not change: the photo itself did not. *(call)*

## Web app

- The condition is one more entry in the one description of the filter; in the address `favorite=yes`. *(name is a call)*
- The timeline, an album and the viewer over them show the same star without a new request.
- Presses of one star in quick succession end with the last one, whatever order the answers come in.
- **Fixed on the way:** after an Undo, or any change that affects the filter, the viewer reads again the neighbours of the photo that is on the screen now. Today it keeps the old ones, and one photo can be skipped (left over from A11c). With favorites this becomes an everyday case.
- The star says what it does (Add to favorites, Remove from favorites) and whether it is on. On tiles the mark is read out with the photo.
- Tokens only: `accent` for the star, over the backing the other marks have; both size modes, both themes, English and Russian.

## For A12

The owner plans to take everything about private and family off the screen while a family has one member. So the Favorites section does not belong to "Whose", which will go, and the star keeps its corner with or without a lock beside it.

## Limits

On the 50,000-item demo archive with 2,000 favorites, locally: the timeline, the summary and the neighbours answer within 300 ms with `favorite=true`, and the page without a filter is not noticeably slower than now. `pnpm db:demo` marks some favorites for this. *(call)*

## How we will know it works

- **API:** mark and take off, twice the same, 500 and 501 ids; every role; the condition alone and with others in all three requests, the counts matching the pages; two members' stars on one photo do not mix; a photo hidden by its owner leaves the other's favorites and counts and comes back with its star; the same through the trash; another family's photo is `404`.
- **Unit:** the star's press does not open or select; none on touch or while selecting; the store when a request fails, on quick presses, and when a photo leaves the condition and is brought back; the viewer's neighbours after Undo.
- **End to end, en and ru:** star two photos on tiles, filter Favorites, open one, take the star off, Next, close, Undo; star a selection; a viewer stars a photo, and the owner does not see that star.
- **In the browser** at 1440 and 375, light and dark, compact and large: tiles plain, under the pointer, favorite, favorite and private, selected; the smallest tiles; the viewer's bar; the panel with the new section; the condition with nothing found.

## Documents to update in the same change

- `docs/architecture/backend.md`: the table, the route, the parameter. `docs/architecture/frontend.md`: the `/favorites` row goes; the star, the key F, the condition.
- `docs/design/components/PhotoTile/README.md`: the star beside the lock and when it can be pressed.
- `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`: A11d settled.
- `openapi.json` and the API client, regenerated.

## Left to the builder

File and component names, the exact wording of messages, the filled star icon (the icon set is outlined), and indexes, if the limits need any.
