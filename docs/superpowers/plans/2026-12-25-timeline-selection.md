# Selection and Keyboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the photos page, in albums and in the trash, a person selects a range or a whole group in two actions, and moves, selects, opens and deletes from the keyboard.

**Architecture:** What is selected follows from pure functions over ids (`picks.ts` in web-core), which the three stores share. A store first loads what a range or a group lacks ("gathering"), then changes the selection once. The keyboard is one helper in web-ui (`TileKeys`) that makes the tiles one tab stop and moves the focus over the rows each page lays out.

**Tech Stack:** Angular 22 signals and NgRx SignalStore, Transloco, Vitest (jsdom), Playwright; NestJS for one error code.

**Spec:** `docs/superpowers/specs/2026-12-25-timeline-selection-design.md`

## Global Constraints

- No new route and no schema change. At most 3 months load at a time, in pages of 500.
- Shift+click only adds. Nothing is added until everything needed is loaded; a failure or Cancel leaves the selection as it was.
- With 50,000 photos and 10,000 selected, selecting a tile and moving the focus stay under 100 ms.
- Web: standalone, OnPush, signals; no literal text; tokens only; en and ru keys; no `::ng-deep`, `!important` or `.mat-mdc-*`. On touch screens the hit area is at least `hit-target-touch`.
- Layers (Sheriff): `data-access` may import `web-core` but not `web-ui`; a feature's `ui` may import `web-ui` but neither `web-core`, `data-access` nor the API client; `web-ui` does not import `web-core`; features never import each other.
- Month headings keep their height: the timeline is laid out by it.
- Run lint after tests and builds, never beside them.
- Commits: Conventional Commits, ending with the attribution lines of the session.

Run single specs from `apps/web`: `pnpm exec ng test --watch=false --include=../../libs/web/<path>.spec.ts`. A component spec needs a second `--include` of any other component spec to run.

## Review Focus

- An upload ends, and the timeline is read again, while a range is still loading: the range completes with everything that lies between the two photos then. → Task 3.
- The photo selected last was taken out, or deleted by someone else, before the Shift+click: only the clicked photo is selected, not a range from a place nobody sees. → Tasks 1, 3.
- Delete or Esc pressed in a dialog, a menu or the open photo: the selection behind is not touched. → Tasks 2, 5.
- Months above load, or the tile size changes, while the keyboard is on a tile: the focus stays on that photo. → Tasks 2, 5.
- A photo deleted in the viewer while it was selected: it leaves the selection, and the rest stays. → Task 5.

## Files

| File | Responsibility |
| --- | --- |
| `libs/web/core/src/picks.ts` (new) | Pure: what is selected after a click, a range, a stretch, a group |
| `libs/web/ui/src/tiles/tile-keys.ts` (new) | The neighbour of a tile; the focus and the keys on tiles; the page's Delete and Esc |
| `libs/web/ui/src/tiles/group-ring.ts` (new) | The ring of a month or a day |
| `libs/web/ui/src/tiles/photo-tile.*` | Its ring leaves the tab order |
| `gallery/data-access/timeline.store.ts`, `album.store.ts` | Gathering, ranges, groups |
| `gallery/feature/tile-press.ts` | Shift+click |
| `gallery/ui/month-heading.ts`, `selection-bar.*` | The month's ring; progress, Cancel, Select all |
| `gallery/feature/timeline.page.*`, `album.page.*` | Put them together |
| `libs/web/features/trash/src/**` | The same in the trash |
| `apps/api/src/modules/exports/export-input.ts` | `EXPORT_TOO_LARGE` for too many ids |

`gallery/` stands for `libs/web/features/gallery/src/`, `trash/` for `libs/web/features/trash/src/`.

---

### Task 1: What is selected, as pure functions

**Files:**
- Create: `libs/web/core/src/picks.ts`; export all of it from `libs/web/core/src/index.ts`
- Test: `libs/web/core/src/picks.spec.ts`

**Interfaces — Produces:**

```ts
export interface Picks {
  ids: ReadonlySet<string>;
  /** The photo selected last: a range starts here. Null when it was taken out. */
  anchor: string | null;
  /** What was selected before the Shift+arrow stretch now under way. */
  base: ReadonlySet<string> | null;
}
export const NO_PICKS: Picks;
/** How a selecting action that may need loading ended. */
export type Gathered = 'done' | 'cancelled' | 'failed';
/** The ids from `a` to `b` in either direction, both included; empty when either is missing. */
export function between(order: readonly string[], a: string, b: string): string[];
export function togglePick(picks: Picks, id: string): Picks;
export function pickRange(picks: Picks, order: readonly string[], id: string): Picks;
/** `fresh`: Shift was just pressed on `from`. */
export function pickStretch(picks: Picks, order: readonly string[], from: string, to: string, fresh: boolean): Picks;
/** All of a group that is wholly selected goes; otherwise the rest of it comes. */
export function toggleGroup(picks: Picks, group: readonly string[]): Picks;
export function dropPicks(picks: Picks, gone: ReadonlySet<string>): Picks;
```

- [ ] **Step 1: Write the failing tests** (`order = ['a','b','c','d','e']`; `ids(p)` is `[...p.ids]`):

```ts
it('a range takes both ends in either direction and never takes photos out', () => {
  expect(ids(pickRange(togglePick(NO_PICKS, 'b'), order, 'd'))).toEqual(['b', 'c', 'd']);
  const back = pickRange(togglePick(NO_PICKS, 'd'), order, 'b');
  expect(new Set(back.ids)).toEqual(new Set(['b', 'c', 'd']));
  expect(new Set(pickRange(back, order, 'c').ids)).toEqual(new Set(['b', 'c', 'd']));
});
it('the end of a range starts the next one', () => {
  const p = pickRange(pickRange(togglePick(NO_PICKS, 'a'), order, 'b'), order, 'd');
  expect(p.anchor).toBe('d');
  expect(p.ids.size).toBe(4);
});
it('without a photo to start from, only the clicked one is selected', () => {
  expect(ids(pickRange(NO_PICKS, order, 'c'))).toEqual(['c']);
  const takenOut = togglePick(togglePick(NO_PICKS, 'a'), 'a');
  expect(ids(pickRange(takenOut, order, 'c'))).toEqual(['c']);
  const deleted = dropPicks(togglePick(NO_PICKS, 'a'), new Set(['a']));
  expect(ids(pickRange(deleted, order, 'c'))).toEqual(['c']);
});
it('a stretch gives back what it added, and leaves what was selected before', () => {
  let p = togglePick(NO_PICKS, 'd');
  p = pickStretch(p, order, 'b', 'c', true);
  p = pickStretch(p, order, 'b', 'd', false);
  p = pickStretch(p, order, 'b', 'e', false);
  expect(new Set(p.ids)).toEqual(new Set(['b', 'c', 'd', 'e']));
  p = pickStretch(p, order, 'b', 'b', false);
  expect(new Set(p.ids)).toEqual(new Set(['b', 'd']));
});
it('a group: the rest comes, then all of it goes', () => {
  const some = togglePick(NO_PICKS, 'b');
  const all = toggleGroup(some, ['a', 'b', 'c']);
  expect(new Set(all.ids)).toEqual(new Set(['a', 'b', 'c']));
  expect(all.anchor).toBe('a');
  expect(toggleGroup(all, ['a', 'b', 'c'])).toEqual(NO_PICKS);
});
```

- [ ] **Step 2: Run** `picks.spec.ts`. Expected: FAIL, `./picks` cannot be resolved.
- [ ] **Step 3: Implement** the functions. Inputs are never mutated; every function but `pickStretch` sets `base` to null.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): ranges and groups of a selection as pure functions`.

---

### Task 2: The focus and the keys on tiles

**Files:**
- Create: `libs/web/ui/src/tiles/tile-keys.ts`; export from `libs/web/ui/src/index.ts`
- Modify: `libs/web/ui/src/tiles/photo-tile.ts`, `photo-tile.html`
- Test: `libs/web/ui/src/tiles/tile-keys.spec.ts`, `photo-tile.spec.ts`

**Interfaces — Produces:**

```ts
export interface KeyRow { tiles: readonly { id: string; width: number }[] }
/** Rows in reading order; null stands for photos not loaded yet. */
export type KeyRows = readonly (KeyRow | null)[];
export type Arrow = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';
/** `column`: the px from the row's start that Up and Down keep to. 'gap': not loaded yet. */
export function neighbour(rows: KeyRows, id: string, arrow: Arrow, gap: number, column: number | null):
  { id: string; column: number } | 'gap' | null;

export interface KeyPage {
  /** Holds the tiles, `[data-id]` each; takes Tab for them. */
  canvas: Signal<ElementRef<HTMLElement> | undefined>;
  rows: Signal<KeyRows>;
  gap: number;
  /** The part of a tile that takes the focus; the tile itself by default. */
  focusable?: (tile: HTMLElement) => HTMLElement | null;
  canSelect: () => boolean;
  toggle: (id: string) => void;
  stretch: (from: string, to: string, fresh: boolean) => void;
  open?: (id: string) => void;
  /** The lower edge of the sticky heading in the window, in px. */
  edge: () => number;
  /** Brings a tile that may not be rendered to the screen; by default the window scrolls to it. */
  show?: (id: string) => void;
  /** The arrow ran into photos not loaded yet. */
  more: (arrow: Arrow) => void;
}
/** Create in an injection context. */
export class TileKeys {
  constructor(page: KeyPage);
  /** The focus is on a tile or a group's ring. */
  readonly inside: Signal<boolean>;
  /** The tile that has, or had last, the focus. */
  readonly current: Signal<string | null>;
  /** For `[tabindex]` of the canvas, of a tile, and of the ring of a group with these tiles. */
  canvasTab(): 0 | -1;
  tileTab(id: string): 0 | -1;
  focus(id: string): void;
}
/** The page's own key, or null when it belongs to a field, a dialog, a menu, or was handled. */
export function pageKey(event: KeyboardEvent): 'delete' | 'escape' | null;
// PhotoTile
readonly checkTab = input<0 | -1>(-1);   // tabindex of the check ring
```

- [ ] **Step 1: Write the failing tests for `neighbour`**, with rows `[[a 100, b 200], [c 50, d 50, e 200], null, [f 300]]` and gap 2:

```ts
it('left and right follow the reading order across rows', () => {
  expect(go('b', 'ArrowRight')).toMatchObject({ id: 'c' });
  expect(go('c', 'ArrowLeft')).toMatchObject({ id: 'b' });
  expect(go('a', 'ArrowLeft')).toBeNull();
});
it('down goes to the tile under the middle, and keeps the column', () => {
  expect(go('b', 'ArrowDown')).toEqual({ id: 'e', column: 202 });
  expect(go('a', 'ArrowDown')).toEqual({ id: 'c', column: 50 });
  expect(neighbour(rows, 'c', 'ArrowUp', 2, 202)).toEqual({ id: 'b', column: 202 });
});
it('stops at photos not loaded yet and at the ends', () => {
  expect(go('e', 'ArrowRight')).toBe('gap');
  expect(go('d', 'ArrowDown')).toBe('gap');
  expect(go('f', 'ArrowUp')).toBe('gap');
  expect(go('f', 'ArrowDown')).toBeNull();
});
```

- [ ] **Step 2: Write the failing tests for `TileKeys` and `pageKey`** on a small host component whose template renders its `rows` as links `[data-id]` with the tab indexes above:

```ts
it('Tab enters once, on the first tile on the screen, then on the one left');
// canvas.focus() → activeElement is the first tile whose top >= edge(); canvasTab() is -1, only that tile has tabindex 0;
// move with ArrowRight, focus an outside button, canvas.focus() again → the same tile. A pointerdown on the empty canvas moves no focus.
it('Space selects, Enter opens, and the page does not scroll');
// toggle called with the id; open called with the id; both events defaultPrevented; neither runs when the target is a button inside the tile, nor with Ctrl or Meta.
it('Shift+arrows stretch from the tile where Shift was pressed');
// Shift+Right twice → stretch calls [a, b, true], [a, c, false]; Shift up, then Shift+Left → [c, b, true]. Without canSelect the focus moves and stretch is not called.
it('keeps the focus on a photo that moved to another row');
it('goes to the next photo when the focused one is gone, and to the previous one at the end');
it('takes no focus when it was elsewhere');
// rows change with document.activeElement on an outside input → it stays there.
it('scrolls just enough to show the whole tile under the heading');
// tile above edge() → scrollBy top = rect.top - edge(); tile below innerHeight → rect.bottom - innerHeight; visible → no scrollBy.
it('asks for more at photos not loaded yet, and stays');
it.each([['Delete', 'delete'], ['Backspace', 'delete'], ['Escape', 'escape'], ['a', null]])('pageKey %s');
it('pageKey leaves alone fields, overlays and handled events');
// target in input, textarea, [contenteditable=true] or .cdk-overlay-container; event.defaultPrevented; Ctrl, Meta or Alt held → null.
```

- [ ] **Step 3: Run both specs.** Expected: FAIL, `./tile-keys` cannot be resolved.
- [ ] **Step 4: Implement.** While the focus is outside, the canvas itself has tabindex 0 and hands a focus that did not come from the pointer to the right tile; while it is inside, the canvas has -1 and the current tile 0. To know that a re-render took the focus away, note the focused tile in an `effect` on `rows` (it runs before the template updates, as in `hold-place.ts`) and look again in `afterNextRender`.
- [ ] **Step 5: `PhotoTile`:** test that the ring's `tabIndex` is -1 by default and 0 with `checkTab` 0; bind it.
- [ ] **Step 6: Run** both specs and `photo-tile.spec.ts`. Expected: PASS.
- [ ] **Step 7: Commit** `feat(web): arrow keys between tiles`.

---

### Task 3: The timeline store selects ranges and months

**Files:**
- Modify: `gallery/data-access/timeline.store.ts`
- Test: `gallery/data-access/timeline.store.spec.ts`

**Interfaces — Consumes:** Task 1. **Produces** on `TimelineStore`:

```ts
gathering: Signal<boolean>;
/** How many photos of each month are selected. */
pickedByMonth: Signal<ReadonlyMap<string, number>>;
selectTo(id: string): Promise<Gathered>;
toggleMonth(month: string): Promise<Gathered>;
stretch(from: string, to: string, fresh: boolean): void;
/** Stops a selection still loading. */
stopGathering(): void;
```

`toggle`, `clearSelection` keep their signatures. State: `anchor` and `base` join `chosen`, which stays the map of id to item.

- [ ] **Step 1: Write the failing tests** in `selection`, with the file's `FakeApi`, `opened`, `settle`; `data` gets `'2024-01': [[tile('x', …)], [tile('y', …)]]` between the two months:

```ts
it('a range loads the months in between and selects all of it at once', async () => {
  const { store } = await opened('2024-03', '2023-12');
  store.toggle('b');
  const done = store.selectTo('c');
  expect(store.gathering()).toBe(true);
  expect(store.selectedCount()).toBe(1);
  await settle();
  expect(await done).toBe('done');
  expect(new Set(store.selected())).toEqual(new Set(['b', 'x', 'y', 'c']));
  expect(store.gathering()).toBe(false);
});
it('a range inside what is loaded needs no request');
it('loads at most MAX_LOADS months at once, those on the screen first');
it('an upload during a range: the range has what lies between at the end');
// hold(), selectTo, load() with a new photo in 2024-01, release → the new photo is selected too.
it('a month that cannot be read fails the range and leaves the selection');
// release(true) → 'failed', selected is ['b'], gathering false; the month's own state is 'failed'; a second selectTo reads it again.
it.each(['stopGathering', 'clearSelection'])('%s stops loading what nobody needs', …);
// → 'cancelled'; no further page of a month that is not wanted is asked for.
it('another selecting action takes the place of the one loading');
// selectTo('c') held, toggle('a') → first is 'cancelled', selected is ['b', 'a'].
it('after the photo selected last was deleted by someone else, a range is one photo');
it('toggleMonth loads the month, selects it, then takes it out');
it('a partly selected month is completed first');
it('pickedByMonth counts the selection by month');
it('a photo dropped by re-reading its month leaves the selection and the anchor');
```

- [ ] **Step 2: Run the store spec.** Expected: the new tests FAIL, `selectTo is not a function`.
- [ ] **Step 3: Implement.** A `needed` set joins `wanted` in `pump` (after it) and in the loop condition of `read`. A range needs every month from the newer photo's to the one before the older photo's to be `ready`; stale months are read again, the older photo's own month included (corrected by the final review: they counted as ready, and a range after an upload quietly lacked the new photos). Needed months that are `failed` go back to `idle` first. Whether it is complete is checked after every reading of a month or the summary; months gone from the summary are no longer needed. The order for `pickRange` is taken when it is complete.
- [ ] **Step 4: Run the store spec.** Expected: PASS, the old tests included.
- [ ] **Step 5: Commit** `feat(web): the timeline store selects ranges and whole months`.

---

### Task 4: Shift+click, the month's ring and the progress in the bar

**Files:**
- Create: `libs/web/ui/src/tiles/group-ring.ts` (+ export)
- Modify: `libs/web/ui/icons.json` (`remove`), then `pnpm icons:build`; `gallery/feature/tile-press.ts`; `gallery/ui/month-heading.ts`; `gallery/ui/selection-bar.{ts,html,scss}`; `gallery/feature/timeline.page.{ts,html,scss}`; the texts in `apps/web/src/i18n/{en,ru}.json` (`tiles`) and `apps/web/src/i18n/gallery/{en,ru}.json`
- Test: `libs/web/ui/src/tiles/group-ring.spec.ts`, `gallery/feature/selection-bar.spec.ts`, `gallery/feature/timeline.page.spec.ts`

**Interfaces — Consumes:** Tasks 1, 3. **Produces:**

```ts
export type GroupState = 'none' | 'some' | 'all';
export function groupState(selected: number, total: number): GroupState;
// <sk-group-ring>: a button; aria-pressed false | mixed | true; icon none | remove | check
state = input.required<GroupState>(); label = input.required<string>(); tab = input<0 | -1>(0); toggled = output<void>();
// MonthHeading
selectable = input(false); state = input<GroupState>('none'); selecting = input(false); ringTab = input<0 | -1>(-1); toggled = output<void>();
// SelectionBar
gathering = input(false); canSelectAll = input(false); stop = output<void>(); selectAll = output<void>();
// TileSelection (tile-press.ts)
selectTo: (id: string) => void;
```

Texts (en / ru): `tiles.selectGroup` "Select {name}" / "Выбрать: {name}"; `gallery.selection.gathering` "Adding the rest…" / "Добавляем остальные…"; `gallery.selection.stop` "Cancel" / "Отменить"; `gallery.selection.all` "Select all" / "Выбрать всё"; `gallery.selection.failed` "Could not load all the photos. The selection has not changed" / "Не удалось загрузить все фото. Выбор не изменился".

- [ ] **Step 1: Write the failing tests:**

```ts
// group-ring.spec.ts
it('groupState: 0 of 3 and 0 of 0 are none, 1 of 3 is some, 3 of 3 is all');
it.each([['none', 'false'], ['some', 'mixed'], ['all', 'true']])('%s is aria-pressed %s and named');
// selection-bar.spec.ts
it('while gathering shows the progress and Cancel in place of every action');
// selection-gathering visible, selection-stop emits stop; selection-download, -add, -more absent; selection-count present when count > 0
it('offers Select all in More, above the divider, only with canSelectAll');
// timeline.page.spec.ts (fakeStore gains gathering, pickedByMonth, selectTo, toggleMonth, stretch, stopGathering)
it('Shift+click selects to the photo, on the tile and on its ring, and never opens it');
// selectTo called with the id, toggle not; click event defaultPrevented; also with nothing selected
it('Shift+mousedown marks no text');          // mousedown defaultPrevented with Shift, not without
it('Ctrl+click and Cmd+click are left to the browser, also while selecting');
it("the month's ring selects the month and shows none, some and all");
// 'all' only when the month is ready and pickedByMonth equals photos + videos
it('without asset:read there are no rings');
it('the bar shows while gathering with nothing selected, and Cancel stops it');
it('a failed range says so');                 // snack with gallery.selection.failed
```

- [ ] **Step 2: Run the three specs.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Shift is handled in the capture-phase click of `TilePress`, before the check ring's own handler. The ring stands before the month's name, `--space-6` in size, inside the height of the name's line; it is shown on `:hover` and `:focus-within` of the heading and while selecting, and with `@media (hover: none)` only while selecting; on `pointer: coarse` a pseudo-element widens the hit area to `--hit-target-touch`. The name moves aside only while the ring shows.
- [ ] **Step 4: Run the three specs, `timeline-layout.spec.ts`, `pnpm i18n:check` and `pnpm --filter @swarm-keeper/web check:styles`.** Expected: PASS.
- [ ] **Step 5: Look at it** at 1440 and 375, light and dark, compact and large: ring hidden, hovered, some, all; the bar gathering with 0 and with 214 selected. The month's heading keeps its height (measure it with and without the ring).
- [ ] **Step 6: Commit** `feat(web): Shift+click and whole months on the timeline`.

---

### Task 5: The keyboard on the timeline

**Files:**
- Modify: `gallery/feature/timeline.page.{ts,html,scss}`; `tiles` texts
- Test: `gallery/feature/timeline.page.spec.ts`

**Interfaces — Consumes:** `TileKeys`, `pageKey`, `KeyRows` (Task 2); the store (Task 3); `TimelineView.scrollTo/top/height/start`.

Texts: `tiles.photos` "Photos" / "Фотографии" (the canvas's `aria-label`, with `role="group"`).

- [ ] **Step 1: Write the failing tests** in a new block `the keyboard`:

```ts
it('the tiles are one tab stop, and no check ring is one');
it("Shift+Tab reaches the ring of the focused tile's month only");
// ringTab is 0 for the month of keys.current() while inside, -1 for the others
it('arrows cross into the next month, and stay at one still loading');
// at the gap: view scrolls by half its height in the arrow's direction, the focus stays
it('goes to a tile that is not rendered yet, and scrolls it under the heading');
it('Enter opens the photo while selecting too, with fromTimeline in the state');
it('Delete and Backspace move the selection to the trash with the usual question');
// one: deleteSelected at once; two: dialog first; none selected or not canDeleteSelection: nothing
it('Esc stops gathering first, then clears the selection');
it('Esc and Delete in the open photo leave the selection alone');
// outlet activated → neither clearSelection nor deleteSelected is called
it('a photo deleted in the viewer leaves the selection, the rest stays');
it('the focus stays on its photo when a month above loads and when the tile size changes');
```

- [ ] **Step 2: Run the page spec.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** `rows` come from `layout()`: every block's rows, then null when it has a `rest`. `show(id)` finds the row, scrolls by `view.scrollTo` as little as shows it whole, and sets `focused` so that it is rendered; `focusPhoto` goes through `keys.focus`. The host's `(document:keydown.escape)` becomes `(document:keydown)` with `pageKey`; an activated `RouterOutlet` means the viewer has the keys.
- [ ] **Step 4: Run all gallery specs.** Expected: PASS.
- [ ] **Step 5: Try it in the browser** on 50,000 photos: hold ArrowDown through ten months, hold Shift+ArrowDown, resize the window with a tile focused, delete ten photos from the keyboard. The focus is never on `body`; the focused tile is never under the heading.
- [ ] **Step 6: Commit** `feat(web): the keyboard on the timeline`.

---

### Task 6: Albums

**Files:**
- Modify: `gallery/data-access/album.store.ts`, `gallery/feature/album.page.{ts,html,scss}`
- Test: `gallery/data-access/album.store.spec.ts`, `gallery/feature/album.page.spec.ts`

**Interfaces — Consumes:** Tasks 1, 2, 4. **Produces** on `AlbumStore`: `gathering`, `selectTo(id): Promise<Gathered>`, `selectAll(): Promise<Gathered>`, `stretch(from, to, fresh)`, `stopGathering()`, with the meaning they have in Task 3.

- [ ] **Step 1: Write the failing tests:**

```ts
// album.store.spec.ts
it('selectAll loads the remaining pages, then selects everything');
it('selectAll waits for a page already loading instead of asking twice');
it('selectAll fails when a page fails, and leaves the selection');
it('opening another album ends gathering');       // 'cancelled', nothing selected
it('selectTo selects between two loaded photos in either direction');
// album.page.spec.ts
it('Select all is in the album menu and in the More menu of the selection');
// for a viewer too; absent from the bar when everything is selected, and from the menu of an empty album
it('Shift+click, arrows, Space, Enter, Delete and Esc work as on the timeline');
// Enter opens /albums/:id/photos/:photo with fromAlbum; Delete asks as deleteSelection does; at the last loaded row the arrow calls loadMore
```

- [ ] **Step 2: Run both specs.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** `loadMore` returns the request under way, so that `selectAll` can await it. `selected` stays a set of ids. `hasMenu` is true for an album with photos already, so only the entry is added.
- [ ] **Step 4: Run both specs.** Expected: PASS.
- [ ] **Step 5: Look at it** at 1440 and 375: the album menu, More with Select all, gathering in an album of 1,000 photos.
- [ ] **Step 6: Commit** `feat(web): ranges, Select all and the keyboard in albums`.

---

### Task 7: The trash

**Files:**
- Modify: `trash/data-access/trash.store.ts`, `trash/feature/trash.page.{ts,html,scss}`, the `trash` texts
- Test: `trash/data-access/trash.store.spec.ts`, `trash/feature/trash.page.spec.ts`

**Interfaces — Consumes:** Tasks 1, 2, 4 (`GroupRing`). **Produces** on `TrashStore`: `gathering`, `selectTo(id)`, `toggleDay(day)`, `stretch`, `stopGathering()`; `TrashGroup` gains `complete: boolean` (a later day follows, or there are no more pages).

Texts: `trash.selection.gathering`, `trash.selection.stop`, `trash.selection.failed`, worded as in Task 4.

- [ ] **Step 1: Write the failing tests:**

```ts
// trash.store.spec.ts
it('toggleDay loads until the day is complete, then selects exactly that day');
it('toggleDay on a wholly selected day takes it out');
it('selectTo selects between two photos across days');
it('emptying the trash ends gathering and the selection');
// trash.page.spec.ts
it("a day's ring shows none, some and all; a day not loaded whole is never 'all'");
it('the focus is on the rings: arrows move, Space and Enter toggle once');
it('Shift+click selects to the tile, on the tile and on its ring');
it('Delete deletes forever after its question, and only with archive:purge-trash');
it('Esc stops gathering first, then clears, and leaves the selection behind an open dialog');
```

- [ ] **Step 2: Run both specs.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** `focusable` is the tile's check ring with `checkTab` from `tileTab`. The page's click handler moves to the capture phase and takes the ring's clicks too, so Shift is seen in both places and a click never toggles twice.
- [ ] **Step 4: Run both specs.** Expected: PASS.
- [ ] **Step 5: Look at it** at 1440 and 375, light and dark: the days' rings, the bar gathering.
- [ ] **Step 6: Commit** `feat(web): ranges, whole days and the keyboard in the trash`.

---

### Task 8: Too many photos for one ZIP says so

**Files:**
- Modify: `apps/api/src/modules/exports/export-input.ts`; the `@ApiErrors` of both export routes if 422 `EXPORT_TOO_LARGE` is missing there
- Test: `apps/api/src/modules/exports/exports.spec.ts`

- [ ] **Step 1: Write the failing test:** `POST /exports/estimate` and `POST /exports` with 5001 distinct UUIDs answer 422 `{ code: 'EXPORT_TOO_LARGE', params: { maxItems: 5000, maxBytes: 50 * 2 ** 30 } }`; an empty list still answers 400 `INVALID_REQUEST`.
- [ ] **Step 2: Run it** (needs `pnpm infra:up`). Expected: FAIL, 400 instead of 422.
- [ ] **Step 3: Implement**, building the exception in one place for `export-input.ts` and `exports.service.ts`.
- [ ] **Step 4: Run the exports specs, then `pnpm openapi && pnpm api-client:build`.** Expected: PASS; commit the generated files if they changed.
- [ ] **Step 5: Commit** `fix(api): too many photos for one archive get the right error`.

---

### Task 9: End to end, documents, measurements

**Files:**
- Create: `apps/web-e2e/tests/selection.spec.ts`; move `openLongTimeline` and `july` from `timeline-scale.spec.ts` to `apps/web-e2e/support/timeline.ts`
- Modify: `docs/architecture/frontend.md` (Selection and delete, Trash, the scale's neighbours), `docs/design/README.md` (glossary: the month's ring), `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A11b settled; dragging over tiles deferred)

- [ ] **Step 1: Write the scenarios:**

```ts
test('selects from one year to another, though the years between are not loaded');
// the first photo of July 2020, ArrowDown on the scale ten times, Shift+click the last photo of July 2010 → 11 * 12 selected
test('selects a month, takes it out, and cancels a range');
test('goes through photos, selects and deletes without a mouse');
// Tab, arrows, Space, Shift+ArrowRight, Delete, confirm → tiles gone, the focus on a tile, Undo brings them back
test('Select all in an album adds what is not loaded');
test('a day in the trash is restored whole');
```

- [ ] **Step 2: Run** `pnpm e2e`. Expected: PASS, old scenarios included, in `chromium-en` and `chromium-ru`.
- [ ] **Step 3: Measure** on the production build with 50,000 photos (`pnpm db:demo` into a database of its own, never the dev one) and 10,000 selected: selecting one more tile and one arrow press each take under 100 ms to the next frame; a range over ten years completes, and the page stays responsive meanwhile. Keep the numbers for the PR.
- [ ] **Step 4: Update the documents.**
- [ ] **Step 5: UI verification** as in `CLAUDE.md`: 1440 and 375, light and dark, compact and large, en and ru; all states of Tasks 4, 6 and 7.
- [ ] **Step 6: Run** `pnpm test`, `pnpm typecheck`, `pnpm build`, then `pnpm lint`. Expected: all pass.
- [ ] **Step 7: Commit** `test(web): end-to-end scenarios for selection` and `docs: selection and keyboard on the photos page`.
