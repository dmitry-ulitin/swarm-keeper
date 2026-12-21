# PhotoTile

A photo or video tile in the timeline and albums: a preview with no caption, with state shown by badges on top.

**Layout.** Tiles form justified rows across the whole window, each row up to the height of the tile size: `tile-size-small` (120px), `tile-size-medium` (200px, the default) or `tile-size-large` (300px). Width comes from the aspect ratio; the gap is `space-0`. Above each group — a date heading in `title` with a `caption` line (place, photo count).

**States:**

- **Preview loading** — `media-placeholder` background, no spinner.
- **Processing** — `media-placeholder` and a short `caption` in `ink-muted`: "Processing…".
- **Selectable** — for whoever may delete: a check ring (a button, `aria-pressed`, labelled "Select") in the top-left corner on hover or keyboard focus, and on every tile while anything on the page is selected (touch has no hover). The Trash screen shows it always.
- **Selected** — a `selection-width` (3px) inner `selection` border, the image shrinks slightly, a check mark in the corner: a `selection` circle with an `on-brand` icon.
- **Video** — a duration badge bottom right: `scrim` backing, `on-viewer` text, `caption` style.
- **Favorite** — an `accent` star with a `surface-000` outline, top right.

**Tile size.** `TileSizeSwitch` (`sk-tile-size-switch`), a `mat-button-toggle-group` of three icons with tooltips (`apps`, `grid_view`, `square`), as tall as the buttons around it, sits at the end of the heading of the timeline and of an album; under 37.5em an album gives it its own row. The choice is kept on the device.

**Behavior.** A click opens the viewer (`/photos/:id`); a long press (500 ms) or a click on the circle enters selection mode, where a click toggles the tile instead. Shift+click range selection is deferred. The tile is a link with an `aria-label` (what's in the photo or the file name, and the date); a selectable tile has `aria-selected`. On the Trash screen a click always toggles; tiles there never open the viewer.

**Where it lives.** `PhotoTile` (`sk-photo-tile`) and the row layout `justify` are in `@swarm-keeper/web-ui`. Inputs: `item`, `lang`, `rowHeight` (the row's height in px, picks the thumb), `selectable`, `selected`, `selecting`; output `toggled` when the ring is pressed (the ring's click never reaches a surrounding link).

**The image** comes from the stable URL `/api/v1/assets/:id/thumb?size=256|512` (302 to a presigned URL), with `loading="lazy"` and a `srcset` for two densities; in rows taller than 256px it is the 512 one everywhere.
