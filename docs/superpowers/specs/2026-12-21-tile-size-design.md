# Full-width timeline and tile size

**Status:** approved 2026-12-21.

## Why

On a monitor the timeline sits in the shell's 48rem column, with wide empty bands on both sides, and its tiles are small (120px rows), which is most noticeable on a laptop. The owner wants to look at photos in the timeline itself, without opening each one.

## Goals

- Pages made of tiles use the whole window width: the timeline, the albums list, an album, the trash, and the timeline or album beneath the viewer. The page's side padding (`space-4`) stays. Documents, people, tags, settings and upload keep the 48rem column: they are text and forms.
- Tile size: Small, Medium (default) or Large, a row height of up to 120, 200 or 300px. It no longer depends on the interface size.
- A three-icon switch in the heading row of the timeline and of an album, with tooltips and labels. It is not shown on an empty page, nor while selecting (the selection bar takes the heading's place). The trash follows the chosen size without a switch of its own.
- The heading with the switch sticks to the top while the page scrolls (added after the owner tried it), and changing the size keeps the photo being looked at in place. Under 37.5em an album's heading scrolls away: a long title would take half the screen.
- The choice is kept per device, in `localStorage`. An unknown value, or storage that is off, means Medium.

## Non-goals

Album card size, a continuous slider, virtual scrolling, any API or database change.

## Approaches

- **Where the choice lives:** in the browser (picked by the owner: a monitor and a laptop each keep their own size), or in the profile like `uiSize` (one size everywhere, a migration and an API change).
- **Who widens the page:** the shell by URL, next to `navSection` (picked). Negative margins in the pages are brittle, and lifting the limit everywhere would stretch text and forms.

## How

- Tokens `tile-size-small`, `tile-size-medium`, `tile-size-large` replace `tile-size` and `tile-size-large`.
- `@swarm-keeper/web-ui` holds the size (`TileSizeService`), the switch (`TileSizeSwitch`) and the helpers both features use; web-ui may not import web-core.
- **Sharpness:** a row taller than 256px takes the 512px preview on ordinary screens too. High-density screens already take 512; there is no bigger thumb, so Large there is slightly soft.
- **Loading more:** `IntersectionObserver` reports only changes. On a wide screen a page of 200 small tiles can fit inside the observed area, so the sentinel would stay visible and loading would stall. Observation starts again whenever the items change; a failed load leaves the items alone, so it does not retry in a loop.
