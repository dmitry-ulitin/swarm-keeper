# PhotoTile

A photo or video tile in the timeline and albums: a preview with no caption, with state shown by badges on top.

**Layout.** Tiles form justified rows across the whole window, each row up to the height of the tile size: `tile-size-small` (120px), `tile-size-medium` (200px, the default) or `tile-size-large` (300px). Width comes from the aspect ratio; the gap is `space-0`. Above each group — a date heading in `title` with a `caption` line (place, photo count).

**States:**

- **Preview loading** — `media-placeholder` background, no spinner.
- **Processing** — `media-placeholder` and a short `caption` in `ink-muted`: "Processing…".
- **Selectable** — for whoever may delete: a check ring (a button, `aria-pressed`, labelled "Select") in the top-left corner on hover or keyboard focus, and on every tile while anything on the page is selected (touch has no hover). The Trash screen shows it always.
- **Selected** — a `selection-width` (3px) inner `selection` border, the image shrinks slightly, a check mark in the corner: a `selection` circle with an `on-brand` icon.
- **Video** — a duration badge bottom right: `scrim` backing, `on-viewer` text, `caption` style.
- **Private** — a filled lock (`on-viewer` on `scrim`) top right, only under a mouse, with keyboard focus, and on every private tile while anything on the page is selected (so always on the Trash screen): otherwise it would cover a gallery that is mostly private. Beside a star it stands further from the edge, and in tiles too narrow for both and the check ring it goes below the star. No lock in a personal archive (`locks` off): there it would tell nothing.
- **Favorite** — a filled `accent` star in the top right corner, always in the same place. Its backing is `viewer-bg`, not `scrim`: over a bright photo the light theme's `accent` would be lost on a see-through one.
- **Marks that can be pressed** — one rule for the lock and the star: a filled mark shows the state, an outlined one (`on-viewer` on `scrim`) offers to change it under a mouse, and a press switches it without opening the photo. The star keeps the corner, the lock stands before it. A filled star is always there, the lock is not (see Private). On a touch screen and while selecting both are only marks: a tap on them goes to the tile. While selecting, every tile carries what it would under the mouse: a closed or an open lock, a filled or an empty star, so that both states are in sight before the selection's Show to family and Add to favorites. Neither is a Tab stop; a `title` says what each does.
  - **Star** (`starrable`) — also shows with keyboard focus, where F does the same.
  - **Lock** (`lockable`) — only on photos whose visibility the person may change; an open lock on a photo the family sees. No key: a private photo would be too easy to show by accident.

**Tile size.** `TileSizeSwitch` (`sk-tile-size-switch`), a `mat-button-toggle-group` of three icons with tooltips (`apps`, `grid_view`, `square`), as tall as the buttons around it, sits at the end of the heading of the timeline and of an album; under 37.5em an album gives it its own row. The choice is kept on the device.

**Behavior.** A click opens the viewer (`/photos/:id`); a long press (500 ms) or a click on the circle enters selection mode, where a click toggles the tile instead. Shift+click range selection is deferred. The tile is a link with an `aria-label` (what's in the photo or the file name, and the date); a selectable tile has `aria-selected`. On the Trash screen a click always toggles; tiles there never open the viewer.

**Where it lives.** `PhotoTile` (`sk-photo-tile`) and the row layout `justify` are in `@swarm-keeper/web-ui`. Inputs: `item`, `lang`, `rowHeight` (the row's height in px, picks the thumb), `selectable`, `selected`, `selecting`, `locks`, `starrable`, `lockable`; outputs `starred` and `lockPressed`, and `toggled` when the ring is pressed (the ring's click never reaches a surrounding link).

**The image** comes from the stable URL `/api/v1/assets/:id/thumb?size=256|512` (302 to a presigned URL), with `loading="lazy"` and a `srcset` for two densities; in rows taller than 256px it is the 512 one everywhere.
