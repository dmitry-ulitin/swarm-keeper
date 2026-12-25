# Timeline of the Whole Archive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The timeline covers the whole archive at once: a year and month scale jumps anywhere, months load when they come near the screen, and only nearby rows are rendered.

**Architecture:** The summary gives every month's counts and sum of proportions, so the page can lay out the whole archive with estimated heights. A store loads months on demand; a pure layout module places months and rows on one tall canvas; a view helper turns the window's scroll into a canvas position and corrects it whenever heights above change. The scale is a component of its own over a pure geometry function.

**Tech Stack:** NestJS + Kysely (API), Angular 22 signals and NgRx SignalStore, Transloco, Vitest (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-24-timeline-whole-archive-design.md`

## Global Constraints

- API changes are additive: `GET /api/v1/timeline` without `month` keeps working exactly as today.
- After the route changes run `pnpm openapi && pnpm api-client:build` and commit both files.
- Every query goes through `visibleAssets` inside `FamilyDb.run`: other members' private photos reach neither items, counts nor `ratio`.
- An item's proportion is `width / height`, at most 4, and 1 when either size is missing or 0 (the rule of `justify`).
- At most 3 months load at a time, in pages of 500. Rows render within one screen above and below the visible area. A drag of the scale loads after 150 ms of rest. The phone handle fades 2 s after movement stops.
- The scale shows with at least 2 months and an estimated height over 2 screens. Phone means a window up to 37.5em wide.
- Web: standalone, OnPush, signals; no literal text; tokens only; en and ru keys; no `::ng-deep`, `!important` or `.mat-mdc-*`.
- Layers (Sheriff): `ui` may import neither `data-access` nor the API client; `feature` takes API types through `../data-access`.
- Albums and the trash keep `loadNearEnd` and `holdPlace`; do not change them.
- Run lint after tests and builds, never beside them (Sheriff trips over their temporary files).
- Commits: Conventional Commits, ending with the attribution lines of the session.

## Review Focus

- A photo uploaded while the timeline is at its very top: it appears on the screen, not hidden above a held position. → Task 2 (`heldTop` at 0), Task 5.
- A selected photo that another relative deleted meanwhile: it leaves the selection when its month is re-read, or the next Delete would fail for all of it. → Task 4.
- The oldest months cannot scroll up to the top of the screen: End and Page Down still reach them, and the scale names them. → Task 6.
- Photos dated 1904 or 2099 by a broken camera clock: they get their year on the scale, and their month loads. → Task 1, Task 3.
- The person scrolls away while the timeline is still looking for the photo closed in the viewer: the timeline does not pull them back. → Task 7.

## Files

| File | Responsibility |
| --- | --- |
| `apps/api/src/modules/assets/timeline.service.ts`, `timeline.controller.ts`, `openapi.ts` | `month` filter, `ratio` |
| `libs/web/features/gallery/src/data-access/timeline-months.ts` (new) | Pure changes to the list of months |
| `libs/web/features/gallery/src/data-access/timeline.store.ts` | Loading, queue, selection, actions |
| `libs/web/features/gallery/src/feature/timeline-layout.ts` (new) | Pure: months to a canvas, visible rows, positions |
| `libs/web/features/gallery/src/feature/timeline-view.ts` (new) | Window scroll to canvas position, holding the place |
| `libs/web/features/gallery/src/ui/scale-geometry.ts` (new) | Pure: months to places on the scale and back |
| `libs/web/features/gallery/src/ui/timeline-scale.{ts,html,scss}` (new) | The scale and the phone handle |
| `libs/web/features/gallery/src/feature/timeline.page.*` | Puts them together |
| `apps/api/src/demo-archive.ts`, `demo-plan.ts` (new) | Synthetic archive for development |

Below, `gallery/` stands for `libs/web/features/gallery/src/`.

---

### Task 1: The API gives one month and its proportions

**Files:**
- Modify: `apps/api/src/modules/assets/timeline.service.ts`, `timeline.controller.ts`, `openapi.ts`; `docs/architecture/backend.md` (item 8, Timeline)
- Regenerate: `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`
- Modify: web specs whose `TimelineMonth` literals no longer compile (add `ratio`)
- Test: `apps/api/src/modules/assets/timeline.spec.ts`

**Interfaces — Produces:**

```ts
export interface TimelineMonth { month: string; photos: number; videos: number; ratio: number }
/** `YYYY-MM`, years 0001–9999; undefined → null; anything else → 400 { field: 'month' }. */
export function parseMonth(value: unknown): string | null;
// TimelineService
page(ctx, query: { cursor?: unknown; limit?: unknown; month?: unknown }): Promise<TimelinePage>;
pageQuery(trx, ctx, cursor: Cursor | null, limit: number, month?: string | null);
```

- [ ] **Step 1: Write the failing tests** in `timeline routes`, using the file's `seed`, `page` and `setup`:

```ts
it('gives exactly one month, to its first and last millisecond', async () => {
  const { owner } = await setup();
  await seed(owner, { takenAtLocal: '2024-02-29T23:59:59.999' });
  const first = await seed(owner, { takenAtLocal: '2024-03-01T00:00:00.000' });
  const last = await seed(owner, { takenAtLocal: '2024-03-31T23:59:59.999' });
  await seed(owner, { takenAtLocal: '2024-04-01T00:00:00.000' });
  const got = await page(owner, '?month=2024-03');
  expect(got.items.map((i) => i.id)).toEqual([last, first]);
  expect(got.nextCursor).toBeNull();
  expect(await page(owner, '?month=2019-01')).toEqual({ items: [], nextCursor: null });
});

it('pages inside a month with a cursor', async () => {
  // 5 photos on 2024-03-10, 1 in February; walk ?month=2024-03&limit=2
  // expect pages of 2, 2, 1; 5 distinct ids; the last nextCursor null
});

it('lists months far from today', async () => {
  // photos taken 1904-01-01 and 2099-12-31:
  // the summary's months are ['2099-12', '1904-01'], and each ?month= returns its photo
});

it.each(['2024-13', '2024-3', '0000-01', 'march', ''])('rejects month=%s', async (month) => {
  const { owner } = await setup();
  const res = await owner.get(`/timeline?month=${month}`).expect(400);
  expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'month' } });
});

it('sums the proportions of a month as the web lays them out', async () => {
  // March: 300x200, 200x400, 5000x500 (counts as 4), no size (counts as 1)
  // expect months[0] toEqual { month: '2024-03', photos: 4, videos: 0, ratio: 7 }
});

it("keeps others' private photos and other families out of ratio and the month", async () => {
  // a second member's private 300x200 and another family's photo in the same month:
  // the caller's summary and ?month= answer as if neither existed
});
```

  Extend `summarises photos and videos per month` with `ratio`, and add to the plan test an `explain` of `pageQuery(trx, owner.ctx, null, 500, '2021-05')` with the same two expectations.

- [ ] **Step 2: Run them:** `pnpm --filter @swarm-keeper/api test timeline.spec` → the new tests FAIL.
- [ ] **Step 3: Implement.** The month is a range on the indexed column: `asset.sort_at >= <month>-01` and `< <month>-01 + interval '1 month'`. `ratio` joins `blob` and returns a JSON number (`::float8`), rounded to 3 decimals. Document `month` with `@ApiQuery` and add `ratio` (`type: 'number'`) to `TimelineMonth`, required.
- [ ] **Step 4: Run** the same command → PASS. Then `pnpm openapi && pnpm api-client:build`, `pnpm typecheck`; add `ratio` to web fixtures that fail to compile.
- [ ] **Step 5: Update `backend.md`** item 8: `month`, its 400, `ratio` and its rule.
- [ ] **Step 6: Commit** `feat(api): timeline by month, with the proportions of each month`

---

### Task 2: The layout of the whole archive

**Files:**
- Create: `gallery/data-access/timeline-months.ts` (only the `MonthView` type for now; exported from `data-access/index.ts`), `gallery/feature/timeline-layout.ts`
- Test: `gallery/feature/timeline-layout.spec.ts`

**Interfaces**
- Consumes: `justify` from `@swarm-keeper/web-ui` (unchanged), `tile` from `gallery/feature/testing.ts`.
- Produces:

```ts
// timeline-months.ts
export interface MonthView {
  month: string; photos: number; videos: number; ratio: number;
  items: readonly TimelineItem[];
  /** `idle`: not loaded, or only its first pages; `ready`: complete. */
  status: 'idle' | 'ready' | 'failed';
  /** Where the next page starts while only the first pages are loaded. */
  cursor: string | null;
  /** Complete, but to be read again when next near the screen. */
  stale: boolean;
}

// timeline-layout.ts — every `top` is in canvas px from the top of the archive
export interface LayoutOptions { width: number; rowHeight: number; gap: number; heading: number }
export interface PlacedTile { item: TimelineItem; width: number }
export interface PlacedRow { index: number; top: number; height: number; tiles: PlacedTile[] }
export interface MonthBlock {
  month: string; photos: number; videos: number; status: MonthView['status'];
  top: number; height: number; rows: PlacedRow[];
  /** The part not loaded yet, estimated. */
  rest: { top: number; height: number } | null;
}
export interface TimelineLayout { blocks: MonthBlock[]; height: number }
/** A place in the archive: a block and how far into it, 0 to 1. */
export interface Place { index: number; part: number }

export function estimateHeight(ratio: number, count: number, o: LayoutOptions): number; // without heading
export function layoutTimeline(months: readonly MonthView[], o: LayoutOptions): TimelineLayout;
/** Blocks touching [from, to], each with only its rows touching it, plus the row of `keepId`. */
export function visibleBlocks(l: TimelineLayout, from: number, to: number, keepId?: string | null): MonthBlock[];
export function findRow(l: TimelineLayout, id: string): PlacedRow | null;
export function placeAt(l: TimelineLayout, top: number): Place;
export function topOf(l: TimelineLayout, place: Place): number;
/** Where `top` of the layout `before` is in `after`, so that what was on the screen stays. */
export function heldTop(before: TimelineLayout, top: number, after: TimelineLayout): number;
```

- [ ] **Step 1: Write the failing tests** (`o = { width: 1000, rowHeight: 200, gap: 2, heading: 50 }`; `month(name, items, change?)` builds a `ready` `MonthView` with counts and `ratio` taken from its items):

```ts
it('estimates close to the real rows', () => {
  // 500 items cycling through 3:2, 4:3, 3:4, 16:9, 9:16, 1:1, 5:2
  for (const width of [343, 1384, 2500])
    for (const rowHeight of [120, 200, 300]) {
      // real = sum of row.height + gap over justify(items, width, rowHeight, 2)
      expect(Math.abs(estimated / real - 1)).toBeLessThan(0.15);
    }
});
it('estimates one row when everything fits in it', () => {
  expect(estimateHeight(3, 2, o)).toBe(202);
});
it('puts months one under another, each with its heading', () => {
  // two ready months: blocks[1].top === blocks[0].top + blocks[0].height,
  // rows[0].top === block.top + 50, layout.height === end of the last block
});
it('reserves the estimate for what is not loaded', () => {
  // idle, no items: rows [], rest.top === top + 50, rest.height === estimateHeight(ratio, count, o)
  // idle, first 10 of 40 loaded: rows of the 10, rest estimated from the other 30
});
it('renders only the rows near the screen, and the row that holds the focus', () => {
  // ready month of 300 items: rows of visibleBlocks(l, 1000, 1600) all touch [1000, 1600];
  // keepId of the very first item adds row 0 and nothing else
  // an idle block in range is returned with its rest
});
it('goes from a position to a place and back', () => {
  for (const top of [0, 30, 500, l.height - 1]) expect(topOf(l, placeAt(l, top))).toBeCloseTo(top);
});
describe('heldTop', () => {
  it('stays at the very top', () => {});          // a month added above, top 0 → 0
  it('follows the first visible tile when a month above grows', () => {}); // → top + growth
  it('follows the tile to its new row when the tile size changes', () => {});
    // the held row's top + the same fraction of its new height
  it('takes the next tile when the first one is gone', () => {});
  it('keeps the fraction of a month over placeholders', () => {});
  it('goes to the next month when the month is gone', () => {});
});
```

- [ ] **Step 2: Run:** `pnpm --filter @swarm-keeper/web test` → the new file FAILS.
- [ ] **Step 3: Implement.** The estimate, which measurements against `justify` put within 12% for 500 mixed photos:

```ts
const total = ratio * rowHeight + gap * count;
if (total <= width) return rowHeight + gap;
// A row closes, on average, half a tile past the width, and is then scaled back to it.
const natural = width + total / count / 2;
return Math.ceil(total / natural) * ((rowHeight * width) / natural + gap);
```

  Rows of one month are cached in a `WeakMap` keyed by its `items` array (and the options), so loading one month never lays out the others again. `visibleBlocks` finds the first block by binary search. `heldTop`: at `top <= 0` return 0; if `top` falls in a heading or placeholders, keep the month (the same px in a heading, the same fraction in placeholders); else take the first row whose bottom is below `top`, find its first tile that still exists in `after`, and keep the fraction of the row. If none of that row's tiles exist, try the following rows, then the month.
- [ ] **Step 4: Run** → PASS, `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(web): lay out the whole timeline from month sizes`

---

### Task 3: The scale

**Files:**
- Create: `gallery/ui/scale-geometry.ts`, `gallery/ui/timeline-scale.{ts,html,scss}`, `gallery/ui/month-name.ts`; their specs
- Modify: `gallery/ui/month-heading.ts` (uses `monthName`), `gallery/ui/index.ts`, `docs/design/tokens.json` (then `pnpm tokens:build`), `apps/web/src/i18n/gallery/{en,ru}.json`

**Interfaces — Produces:**

```ts
// month-name.ts: "March 2024" / "Март 2024", moved out of MonthHeading
export function monthName(month: string, lang: string): string;

// scale-geometry.ts
export interface ScaleMonth { month: string; photos: number; videos: number }
export interface ScaleGeometry {
  years: { year: string; top: number; height: number; label: boolean }[];
  months: { month: string; top: number; height: number; tick: boolean }[]; // same order as the input
  height: number;
}
export function scaleGeometry(months: readonly ScaleMonth[], height: number, minYear: number): ScaleGeometry;
export function scaleAt(g: ScaleGeometry, y: number): { index: number; part: number }; // clamps y
export function scaleTop(g: ScaleGeometry, place: { index: number; part: number }): number;

// timeline-scale.ts: <sk-timeline-scale>
months = input.required<readonly ScaleMonth[]>();
current = input.required<{ index: number; part: number }>();
height = input.required<number>();   // px it may take
minYear = input.required<number>();  // px of one label line
handle = input(false);               // the phone's handle instead of the scale
lang = input('en');
jump = output<{ index: number; part: number }>();
dragging = output<boolean>();
```

  Tokens: `timeline-scale` 56px ("Width of the timeline's year scale, compact mode.") and `timeline-scale-large` 72px. Hooks: `data-test="timeline-scale"`, `scale-year`, `scale-bubble`, `scale-handle`.

  Copy: `gallery.scale.label`: "Years and months" / «Годы и месяцы». `gallery.month.failed`: "Could not load this month." / «Не удалось загрузить этот месяц.» The bubble reuses `gallery.month.photos` and `gallery.month.videos`.

- [ ] **Step 1: Write the failing tests.**

```ts
// scale-geometry.spec.ts — months of 2026 (900 photos), 2025 (90), 1978 (10); height 300, minYear 14
it('gives every year its label and shares the rest by photos', () => {
  // free = 300 - 3 * 14 = 258: heights 14 + 258 * 0.9, 14 + 258 * 0.09, 14 + 258 * 0.01; all labelled
});
it('shares a year between its months by photos', () => {});   // 30 and 10 photos: 3 to 1
it('years share the height when labels do not fit', () => {
  // 60 years, height 300, minYear 14: every year 5px, no two labels closer than 14px, the first labelled
});
it('goes from a position to a month and back', () => {});     // also y < 0 → {0, 0}, y > height → {last, 1}
it('keeps years far apart', () => {});                         // 2099 and 1904: two years, both labelled

// timeline-scale.spec.ts
it('is a vertical slider that names the current month', () => {
  // role=slider, aria-orientation=vertical, aria-valuemin 0, aria-valuemax months-1,
  // aria-valuenow = index, aria-valuetext "July 2009" / "Июль 2009", aria-label from gallery.scale.label
});
it('jumps by keyboard', () => {
  // from index 3: ArrowDown → 4, ArrowUp → 2, PageDown → first month listed of the next older year,
  // PageUp → first month listed of the next newer year, Home → 0, End → last; part 0, preventDefault;
  // ArrowDown on the last month emits nothing
});
it('jumps where it is pressed and follows the drag', () => {
  // pointerdown → dragging true + jump(scaleAt(y)); pointermove → jump; pointerup → dragging false
  // pointercancel also ends the drag
});
it('shows a bubble with the month and its counts on hover and while dragging', () => {});
it('the handle shows on movement, fades after 2 s, and stays while dragged or focused', () => {
  // hidden: class without pointer events; a change of `current` shows it again
});
it('has no literal text in its template', () => {}); // literalText(`${UI}/timeline-scale.html`)
```

- [ ] **Step 2: Run** the web tests → FAIL.
- [ ] **Step 3: Implement.** Month ticks show only where a month is at least 6px tall and its tick is at least `minYear` from the nearest label. Counts of 0 weigh as 1. Listen to pointer events with capture, `touch-action: none` on the pressable part. The bubble stays inside the scale's height. The handle is at least `--hit-target-touch`; use an icon already in `libs/web/ui/icons.json`, or add `unfold_more` and run `pnpm icons:build`. Colours: `ink-muted` labels, `brand` for the current year and the mark, `border-strong` ticks, `surface-000` with `shadow-md` for the handle. No fade animation under `prefers-reduced-motion`.
- [ ] **Step 4: Run** the web tests, `pnpm --filter @swarm-keeper/web check:styles`, `pnpm i18n:check` → PASS.
- [ ] **Step 5: Commit** `feat(web): year and month scale`

---

### Task 4: Changes to the list of months

**Files:**
- Modify: `gallery/data-access/timeline-months.ts`
- Test: `gallery/data-access/timeline-months.spec.ts`

**Interfaces — Produces** (all pure; a month that does not change keeps its `items` array, which Task 2's cache relies on):

```ts
/** `reload`: loaded months become stale, failed ones idle. `recount`: only those whose number of
 *  items no longer matches become stale. Months missing from the summary go away. */
export function mergeSummary(months: readonly MonthView[], summary: readonly TimelineMonth[],
  mode: 'reload' | 'recount'): MonthView[];
/** Appends a page to an unfinished month; `nextCursor` null completes it. */
export function addPage(months: readonly MonthView[], month: string, page: TimelinePage): MonthView[];
/** Puts a complete new reading of a month in place of the old one; `stale` stays when asked. */
export function replaceItems(months: readonly MonthView[], month: string, items: readonly TimelineItem[], stale: boolean): MonthView[];
export function dropItems(months: readonly MonthView[], ids: ReadonlySet<string>): MonthView[];
export function patchItems(months: readonly MonthView[], ids: ReadonlySet<string>, change: Partial<TimelineItem>): MonthView[];
/** Puts a re-read item where its date puts it. */
export function placeItem(months: readonly MonthView[], item: TimelineItem): MonthView[];
/** The selection after `month` was read completely: fresh copies in, vanished items out. */
export function reconcileSelection(chosen: ReadonlyMap<string, TimelineItem>, month: string,
  items: readonly TimelineItem[]): ReadonlyMap<string, TimelineItem>;
```

- [ ] **Step 1: Write the failing tests:**
  - `mergeSummary reload marks loaded months stale, retries failed ones, adds and removes months`
  - `mergeSummary recount marks stale only a month whose number of items differs, and keeps the others' arrays` (assert `toBe`)
  - `addPage appends, keeps the cursor, and completes the month on the last page`
  - `an item in a page leaves the month it was shown in before` (for `addPage` and `replaceItems`)
  - `dropItems removes a completed month that became empty, but not an unfinished one`
  - `placeItem replaces in place; moves to another loaded month in (sortAt, id) descending order; leaves for a month that is not loaded`
  - `reconcileSelection drops a chosen item of that month that is gone, updates one that changed, and leaves items of other months alone`
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** Order is `(sortAt, id)` descending; reuse `before` from `timeline.store.ts` by moving it here. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): months of the timeline as pure changes`

---

### Task 5: The timeline loads by month and renders what is near

The store's shape changes, so the store and the page change together. The browser's scrollbar stays until Task 6.

**Files:**
- Create: `gallery/feature/timeline-view.ts`, `timeline-view.spec.ts`
- Modify: `gallery/data-access/timeline-api.ts`, `timeline.store.ts`, `index.ts`; `gallery/feature/timeline.page.{ts,html,scss}`; both specs

**Interfaces**
- Consumes: Tasks 2 and 4.
- Produces:

```ts
// TimelineApi: replaces page()
monthPage(month: string, cursor: string | null): Promise<TimelinePage>; // ?month&limit=500[&cursor]

// TimelineStore state and computed
months: Signal<MonthView[]>; loaded: Signal<boolean>; // the summary has been read once
error: Signal<boolean>;                               // the summary failed
items: Signal<TimelineItem[]>;                        // every loaded item, in timeline order
selected: Signal<ReadonlySet<string>>;                // unchanged for its readers
// methods; those not listed keep their signatures and meaning
load(): Promise<void>;                  // re-reads the summary, 'reload'; on failure sets error
want(months: readonly string[]): void;  // the months near the screen, most wanted first
retry(month: string): void;             // a failed month goes idle and to the front of the queue
refreshSummary(): Promise<void>;        // 'recount'
// gone: groups, nextCursor, done, loading, loadMore, TimelineGroup
export const MAX_LOADS = 3;

// timeline-view.ts — create in the page's injection context
export class TimelineView {
  constructor(parts: {
    canvas: Signal<ElementRef<HTMLElement> | undefined>;
    head: Signal<ElementRef<HTMLElement> | undefined>; // the sticky heading or selection bar
    layout: Signal<TimelineLayout>;
  });
  /** The canvas position under the lower edge of the sticky heading. */
  readonly top: Signal<number>;
  /** Height of the window below that edge. */
  readonly height: Signal<number>;
  /** Moves there at once (clamped to the archive). */
  scrollTo(top: number): void;
  /** Runs for scrolling by the person, never for our own corrections. */
  onUserScroll(listener: () => void): void;
}
```

- [ ] **Step 1: Write the failing store tests.** `FakeApi` answers `monthPage` from a map of months. Rewrite the page-based tests (loading, grouping, reload depth, stale cursor, polling placement) as:
  - `load reads the summary only; months start idle`
  - `want loads the months asked for, three at a time, in the given order`
  - `a month no longer wanted is not requested; one already on its way still lands`
  - `a month over one page is read to its end with the cursor`; `it stops between pages when no longer wanted, and goes on from the cursor later`
  - `a failed month is failed alone, is not asked again by want, and loads on retry`
  - `a reload marks loaded months stale; they keep their items until the new reading replaces them whole`
  - `an answer asked for before a reload lands but stays stale`
  - `a finished upload re-reads the summary at most once per 2 s`
  - `polling moves an item to the month of its new date and re-reads the counts`
  - `the selection and what it allows survive its month becoming stale` and `a selected photo deleted by someone else leaves the selection when its month is read again`
  - the visibility, selection, documents and trash tests keep their expectations; `restore` and `undoDocuments` re-read the summary instead of the first page
- [ ] **Step 2: Write the failing view tests** (a host with a canvas; `getBoundingClientRect` mocked as in `hold-place.spec.ts`, `window.scrollTo` spied):
  - `top is the canvas position under the heading`
  - `a layout that grew above the screen moves the window by as much, once`
  - `stays at the very top when something is added above`
  - `our own correction is not a user scroll`; `scrollTo clamps to the archive`
- [ ] **Step 3: Write the failing page tests.** Replace the "load more" and "near end" tests:
  - `shows every month's heading in range with its counts, and placeholders until it loads`
  - `renders only rows near the screen` (a ready month of 2,000 items: tiles rendered < 200)
  - `asks for the months near the screen, those on it first`
  - `a failed month says so in its place, and Retry asks for it again` (`data-test="month-failed"`, `month-retry`)
  - `is empty only once the summary says there is nothing`
  - `a new photo at the top of the timeline is on the screen` (at top 0 the summary and month gain an item: its tile is rendered and nothing scrolls)
- [ ] **Step 4: Run** → FAIL.
- [ ] **Step 5: Implement the store.** The queue replaces its waiting list on every `want`, takes the next month whenever fewer than `MAX_LOADS` are on their way, and re-checks between the pages of a month. Unloaded and unfinished months append page by page (`addPage`); stale ones read whole, then `replaceItems`. A month needs loading when it is `idle`, or `ready` and stale. A counter bumped by `load` tells a stale answer.
- [ ] **Step 6: Implement the view.** The position follows the layout without a stored anchor:

```ts
private readonly position = linkedSignal<TimelineLayout, number>({
  source: this.parts.layout,
  computation: (layout, previous) =>
    previous ? heldTop(previous.source, previous.value, layout) : 0,
});
```

  A passive `scroll` listener sets it from the window (canvas top against the heading's lower edge). `afterRenderEffect` compares it with the real scroll position after the DOM has the new height, and calls `window.scrollTo({ behavior: 'instant' })` when they differ by over half a pixel, so the correction lands in the same frame. Remember the position set that way to tell our own scroll event from the person's. While the page lives, `overflow-anchor: none` is on the root element.
- [ ] **Step 7: Implement the page.**
  - One `.canvas` with the layout's height; `section.month` (`data-test="month"`) and rows positioned absolutely inside it, `@for` tracked by month, row index and item id. Rows from `visibleBlocks(layout, top - height, top + 2 * height, focusedId)`; `focusedId` follows `focusin` and `focusout`.
  - The heading's height is `--space-4 + --fa-lh-title + --fa-lh-caption + --space-2`, set on `sk-month-heading`, one line each. A hidden probe element sized with the same tokens and watched by a `ResizeObserver` tells the page when large mode changes them.
  - Placeholders are one element per `rest`, with a repeating background of `media-placeholder` tiles at the current row height. In a failed month the message with Retry sticks below the heading while the month is on the screen.
  - An effect calls `store.want` with the months in the rendered range that need loading, those on the screen first, only when that list changes.
  - `holdPlace`, `loadNearEnd` and the "Load more" button leave this page. `gallery.loadMore` stays: albums use it.
- [ ] **Step 8: Run** `pnpm --filter @swarm-keeper/web test`, `pnpm typecheck`, `pnpm build` → PASS.
- [ ] **Step 9: Look at it.** With `pnpm infra:up`, the API, worker and web app running, open `/` in Playwright at 1440 and 375, scroll down and up, change the tile size in the middle. Nothing on the screen may jump.
- [ ] **Step 10: Commit** `feat(web): the timeline loads by month and renders only what is near`

---

### Task 6: The scale on the page

**Files:**
- Modify: `gallery/feature/timeline.page.{ts,html,scss}`, its spec, `apps/web/src/styles.scss`

**Interfaces — Consumes:** `TimelineScale` (Task 3); `placeAt`, `topOf`, `estimateHeight` (Task 2); `TimelineView` (Task 5).

- [ ] **Step 1: Write the failing tests:**
  - `shows the scale from two months and two screens up` (one long month: none; two short months: none; two long ones: shown, also while selecting)
  - `a jump goes to the month, and the scale names it`
  - `loads nothing while the scale is dragged, and the month under it 150 ms after it rests` (fake timers; also right away when the drag ends)
  - `End names the oldest month though it cannot reach the top, and Up goes on from it` (after the jump `current` stays the asked place until the person scrolls)
  - `scrolled to the very bottom, the scale names the oldest month`
  - `hides the browser's scrollbar only while the scale shows, and gives it back on leaving` (class `sk-own-scroll` on `<html>`)
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
  - Whether it shows comes from the estimates at the page's full width, never from the layout, so its own width cannot switch it off.
  - On a computer it is fixed at the right edge of the window, from the lower edge of the sticky heading to the bottom, `--timeline-scale` wide (`-large` in large mode). The tiles end `--space-2` before it: the page takes that inset off the measured width and pads itself by it. On a phone (`matchMedia('(max-width: 37.5em)')`, guarded for jsdom) it is the handle, and the tiles keep the full width.
  - `html.sk-own-scroll { scrollbar-width: none; scrollbar-gutter: auto; }` in `styles.scss`, with a comment saying why.
  - The viewer (z-index 900) must cover the scale.
- [ ] **Step 4: Run** the web tests, `check:styles`, `pnpm build` → PASS.
- [ ] **Step 5: Look at it** at 1440 and 375, light and dark, compact and large: labels do not overlap, the handle does not block taps when hidden, opening and closing the viewer does not change the width of the rows.
- [ ] **Step 6: Commit** `feat(web): jump to any year in the timeline`

---

### Task 7: Closing the viewer lands on the photo

**Files:**
- Modify: `gallery/data-access/timeline.store.ts`, `gallery/feature/timeline.page.ts`, `gallery/feature/viewer.page.ts`; their specs

**Interfaces — Produces** (on `TimelineStore`):

```ts
/** The photo the page should bring to the screen, or null. */
revealing: Signal<{ id: string; month: string } | null>;
/** Finds its month among the loaded items, else through GET /assets/:id; a 404 or a failure reveals nothing. */
reveal(id: string): Promise<void>;
revealed(): void;
```

- [ ] **Step 1: Write the failing tests.**
  - Store: `reveal takes the month of a loaded item without a request`; `asks for one that is not loaded`; `a photo that is gone reveals nothing`; `a later reveal wins over an earlier answer`.
  - Page: `a tile fully on the screen only gets the focus`; `one elsewhere is scrolled to the middle and focused`; `one in a month not loaded goes to the month, and to the tile once it loads`; `gives up when the month fails or no longer holds it`; `gives up when the person scrolls first`.
  - Viewer: `closing tells the timeline what was shown last` (also when opened from a link); `in an album the focus still returns to the tile as before`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** The viewer calls `timeline.reveal(shown)` in its `onDestroy`, after the root's overflow is restored; the album keeps today's focus by `href`. The page reacts with an effect and focuses with `preventScroll`.
- [ ] **Step 4: Run** → PASS. In the browser check that Chromium's own scroll restoration on Back does not override the reveal; if it does, set `history.scrollRestoration = 'manual'` while the timeline lives and put it back on leaving.
- [ ] **Step 5: Commit** `feat(web): the timeline follows the photo closed in the viewer`

---

### Task 8: A synthetic archive

**Files:**
- Create: `apps/api/src/demo-plan.ts`, `demo-plan.spec.ts`, `demo-archive.ts`
- Modify: `apps/api/package.json`, `package.json` (`db:demo`), `CLAUDE.md` (Commands)

**Interfaces — Produces:**

```ts
export interface DemoItem { takenAtLocal: string; shape: number; video: boolean } // shape: index into SHAPES
export const SHAPES: readonly { width: number; height: number }[]; // 3:2, 4:3, 3:4, 16:9, 9:16, 1:1, 5:2
/** The same list every time: 1978 to 2026, with empty years, most photos after 2016, 2% videos. */
export function demoPlan(count: number): DemoItem[];
```

  Command: `pnpm db:demo --email <member's email> [--count 50000]`: adds the items as that member's **private** photos in their family.

- [ ] **Step 1: Write the failing tests:** `plans exactly as many as asked, the same every time`; `covers 1978 to 2026 unevenly` (the first and last years present, at least 5 years empty, over half after 2016, every present year at least 5 items for 50,000).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement the plan.** **Step 4: Run** → PASS.
- [ ] **Step 5: Implement the command.** Refuse unless `NODE_ENV` is `development` (as `s3-cors.ts` checks its own). Draw two plain images per shape with `sharp` (24 colours over all), upload them once through the storage module as WebP under `demo/<familyId>/`, and point `thumb_256`, `thumb_512` and `preview_1440` rows of every blob at them. Insert blobs, derivatives and assets in chunks of 1,000 inside `FamilyDb.run`, `processing_status` and `status` ready, no jobs queued. The file's header says the previews are shared, so deleting demo photos forever breaks the previews of the rest: `pnpm infra:reset` is the way to clean up.
- [ ] **Step 6: Run it** on the dev database with 50,000 and check `/api/v1/timeline/summary` adds up to 50,000.
- [ ] **Step 7: Commit** `feat(api): a synthetic archive for development`

---

### Task 9: End to end, measurements, documents

**Files:**
- Create: `apps/web-e2e/tests/timeline-scale.spec.ts`
- Modify: `docs/architecture/frontend.md`, `docs/design/README.md`, `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`; other e2e specs only if they relied on the old paging

- [ ] **Step 1: Write the e2e scenarios** (both languages). A fresh member; `sql()` from `support/api.ts` inserts 600 private photos of theirs over 1978–2026, without previews, so no other scenario sees them.
  - `jumps to an old year and opens a photo`: press End on the scale, the 1978 heading is visible, open its tile.
  - `closing the viewer lands on the photo shown last`: open a photo, page with → into an older month, Escape; that photo's tile is in the viewport and focused.
  - `a month that fails recovers`: `page.route` fails the first request with `month=1978-07`; Retry shows its tiles, other months stay.
  - `the place survives an upload`: scrolled to 2009, upload a photo through the header; the first visible tile keeps its position within 2px.
- [ ] **Step 2: Run** `pnpm e2e` → every scenario passes, old ones included.
- [ ] **Step 3: Measure on the 50,000 archive** with a Playwright script in the scratchpad, at 1440 and 375, against a production build of the web app:
  - `GET /timeline/summary` under 300 ms (median of 10);
  - after a jump, headings and placeholders in the next frame, images within 1 s;
  - rendered tiles about the same at the top, in the middle and at the end;
  - no `longtask` over 100 ms while scrolling 20 screens.

  Fix what misses, measure again, and record the numbers in the pull request.
- [ ] **Step 4: UI verification from `CLAUDE.md`** at 1440 and 375, light and dark, compact and large, en and ru: loading, a failed month, empty, a short timeline without the scale, selecting, dragging with the bubble, the viewer over it.
- [ ] **Step 5: Update the documents** listed in the spec's "Documents to update": `frontend.md` (justified layout, grouping, viewer), the glossary row "Timeline scale | Шкала ленты", the "Not yet described" line, A11a settled in the roadmap with what was deferred.
- [ ] **Step 6: Run everything:** `pnpm test`, `pnpm typecheck`, `pnpm build`, then `pnpm lint` → PASS.
- [ ] **Step 7: Commit** `docs: the timeline of the whole archive`

The check on a real iPhone (momentum scrolling when heights are corrected) is the owner's: Chromium does not show it. Name it in the pull request as not checked.
