# Timeline Filters Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the photos page a person leaves only their own, private, recently uploaded photos, or only photos or videos, and the timeline, its counts, the scale and the viewer follow.

**Architecture:** The server turns four optional parameters into conditions in one place, on top of `visibleAssets`, for the timeline, its summary and the viewer's neighbours. In the web app one description of the conditions (`timeline-filter.ts`) drives the address, the request, the panel and the row of conditions. The address is the source of truth; `TimelineStore` applies it, and the viewer takes the ready request parameters from the store.

**Tech Stack:** NestJS, Kysely, PostgreSQL; Angular 22 signals, Router query parameters, NgRx SignalStore, Material and CDK overlay, Transloco; Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-25-timeline-filters-design.md`

## Global Constraints

- Additive to `/api/v1`: without the new parameters every answer stays as it is. No migration, unless Task 7 measures over 300 ms.
- A filter only narrows what `visibleAssets` gives. Errors are `400 INVALID_REQUEST { field }`.
- Address: `show=mine|private`, `uploaded=day|week|month`, `kind=photo|video`. Unknown values are ignored. Changing a condition replaces the address.
- Periods are 24 hours, 7 days and 30 days. The moment is fixed when the page opens or the condition is turned on.
- The Russian word for private is «Личные».
- Web: standalone, OnPush, signals; no literal text; tokens only; en and ru keys; no `::ng-deep`, `!important` or `.mat-mdc-*`. On touch screens the hit area is at least `hit-target-touch`.
- Layers (Sheriff): `data-access` may import `web-core` but not `web-ui`; a feature's `ui` may import `web-ui` but neither `web-core`, `data-access` nor the API client.
- Run lint after tests and builds, never beside them.
- Commits: Conventional Commits, ending with the attribution lines of the session.

API specs need `pnpm infra:up`; run one from `apps/api`: `pnpm exec vitest run src/modules/assets/<name>.spec.ts`. Run a web spec from `apps/web`: `pnpm exec ng test --watch=false --include=../../../libs/web/<path>.spec.ts`. A component spec needs a second `--include` of any other component spec to run.

## Review Focus

- A date that does not exist (`2026-02-30`), the year `0000`, or a parameter given twice: 400, never a database error. → Task 1.
- Conditions changed quickly, answers arriving out of order: the last filter wins. → Task 3.
- An upload ends, or a month was still being read, while the new filter's counts load: no photo of the old filter comes back. → Task 3.
- Over 500 photos are shown to the family under Private and the second request fails: those shown leave, the others stay. → Task 3.
- The last private photo is shown to the family in the viewer: no arrows, and closing gives "Nothing found". → Tasks 4, 6.

## Files

| File | Responsibility |
| --- | --- |
| `assets/timeline-filter.ts` (new) | Reads the parameters; the conditions; their OpenAPI decorator |
| `assets/timeline.service.ts`, `timeline.controller.ts` | Page and summary take a filter |
| `assets/details.service.ts`, `assets.controller.ts` | Neighbours take a filter |
| `gallery/data-access/timeline-filter.ts` (new) | Pure: conditions, address, request parameters |
| `gallery/data-access/timeline-api.ts`, `viewer-api.ts` | Send the parameters |
| `gallery/data-access/timeline.store.ts` | Applies a filter; photos that stop matching leave |
| `gallery/data-access/viewer.store.ts`, `gallery/feature/viewer.page.ts` | Neighbours by the filter; the address; where closing lands |
| `gallery/ui/filter-button.*`, `filter-panel.*`, `filter-chips.*` (new) | The button with its panel or sheet; the row of conditions |
| `gallery/feature/timeline.page.*`, `timeline-view.ts` | Put them together; hold the place |
| `apps/api/src/demo-plan.ts`, `demo-archive.ts` | A demo archive worth filtering |

`assets/` stands for `apps/api/src/modules/assets/`, `gallery/` for `libs/web/features/gallery/src/`.

---

### Task 1: The server filters the timeline, its summary and neighbours

**Files:**
- Create: `apps/api/src/modules/assets/timeline-filter.ts`
- Modify: `timeline.service.ts`, `timeline.controller.ts`, `details.service.ts`, `assets.controller.ts` in the same folder; generated `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`; `docs/architecture/backend.md` (section 9, items 8 and 9)
- Test: `timeline.spec.ts`, `details.spec.ts` in the same folder

**Interfaces — Produces:**

```ts
export interface TimelineFilter {
  owner: 'me' | null;
  visibility: Visibility | null;
  /** ISO 8601 in UTC. */
  uploadedAfter: string | null;
  kind: 'photo' | 'video' | null;
}
export const NO_FILTER: TimelineFilter;
/** The filter's raw query parameters. */
export type FilterQuery = Partial<Record<keyof TimelineFilter, unknown>>;
/** Throws 400 INVALID_REQUEST { field } for a bad value. */
export function parseFilter(query: FilterQuery): TimelineFilter;
/** The photos and videos the caller may see that match. Use inside `FamilyDb.run`. */
export function matchingAssets(trx: Transaction<DB>, ctx: FamilyContext, filter: TimelineFilter);
/** The four @ApiQuery decorators. */
export function ApiTimelineFilter(): MethodDecorator;

// TimelineService
page(ctx, query: { cursor?: unknown; limit?: unknown; month?: unknown } & FilterQuery): Promise<TimelinePage>;
summary(ctx, query?: FilterQuery): Promise<TimelineSummary>;
pageQuery(trx, ctx, cursor, limit, month?: string | null, filter?: TimelineFilter);
export function timelineItems(trx, ctx, filter?: TimelineFilter); // albums keep calling it without one
// DetailsService
neighbors(ctx, id: string, query?: FilterQuery): Promise<AssetNeighbors>;
```

- [ ] **Step 1: Write the failing tests** in `timeline.spec.ts`. In each, `owner` and a second member `other` seed photos with `seed(...)`; `idsOf(who, query)` are the ids of `page(who, query)`.

```ts
it('filters by owner, visibility, upload time and kind, alone and together', async () => {
  // old: owner's family photo, createdAt 2026-01-01; mine: owner's private photo, createdAt 2026-06-01T00:00:00Z
  // clip: owner's private video, createdAt 2026-06-02; theirs: other's family photo, createdAt 2026-06-03
  expect(await idsOf(owner, '?owner=me')).toEqual(expect.arrayContaining([old, mine, clip]));
  expect(await idsOf(owner, '?owner=me')).not.toContain(theirs);
  expect(new Set(await idsOf(owner, '?visibility=private'))).toEqual(new Set([mine, clip]));
  expect(new Set(await idsOf(owner, '?visibility=family'))).toEqual(new Set([old, theirs]));
  // At the moment itself counts.
  expect(new Set(await idsOf(owner, '?uploadedAfter=2026-06-01T00:00:00.000Z'))).toEqual(new Set([mine, clip, theirs]));
  expect(await idsOf(owner, '?kind=video')).toEqual([clip]);
  expect(await idsOf(owner, '?owner=me&visibility=private&uploadedAfter=2026-06-01T00:00:00Z&kind=photo')).toEqual([mine]);
});
it('the filtered summary agrees with the filtered pages', ...);
// for each query above: the summary's photos, videos and ratio per month equal those counted from the pages
it('a filter pages with a cursor and combines with a month', ...); // limit=1, no repeat, no skip
it("no filter reaches others' private photos or another family's", ...);
// each of the queries above, as `owner`, in the pages and in the summary's counts
it.each([
  ['owner', 'someone'], ['visibility', 'secret'], ['kind', 'document'], ['uploadedAfter', 'yesterday'],
  ['uploadedAfter', '2026-02-30T00:00:00Z'], ['uploadedAfter', '0000-01-01T00:00:00Z'],
  ['uploadedAfter', '2026-06-01T00:00:00'], ['kind', ''],
])('refuses %s=%s on every route', async (field, value) => {
  // /timeline, /timeline/summary and /assets/:id/neighbors → 400
  // { code: 'INVALID_REQUEST', params: { field } }
});
it('refuses a parameter given twice', ...); // ?kind=photo&kind=video → 400, field kind
```

In `details.spec.ts`:

```ts
it('neighbors skip what does not match the filter', ...);
// private p1, family f, private p2 by date: /assets/p1/neighbors?visibility=private → next p2
it('neighbors of a photo that does not match itself are the nearest that do', ...);
// /assets/f/neighbors?visibility=private → { previous: p1, next: p2 }
it("another member's private photo is NOT_FOUND with a filter too", ...);
```

- [ ] **Step 2: Run both specs.** Expected: the new tests FAIL (the parameters are ignored).
- [ ] **Step 3: Implement.** `uploadedAfter` must match `YYYY-MM-DDTHH:MM:SS(.sss)?Z`, not be of the year 0000, and give the same day back from `new Date(…).toISOString()`. In `neighbors` the anchor comes from the unfiltered photos and videos, its two neighbours from `matchingAssets`. Controllers take the whole query with `@Query()` and pass it on.
- [ ] **Step 4: Run both specs and `albums`' specs.** Expected: PASS, with the index-plan test unchanged.
- [ ] **Step 5: Run `pnpm openapi && pnpm api-client:build`.** Expected: the diff holds only the four optional parameters on three routes.
- [ ] **Step 6: Describe the parameters in `backend.md`,** including that the given photo of `neighbors` need not match.
- [ ] **Step 7: Commit** `feat(api): the timeline, its summary and neighbours take a filter`.

---

### Task 2: One description of the conditions

**Files:**
- Create: `gallery/data-access/timeline-filter.ts`; export it from `gallery/data-access/index.ts`
- Modify: `gallery/data-access/timeline-api.ts`, `viewer-api.ts`
- Test: `gallery/data-access/timeline-filter.spec.ts`

**Interfaces — Produces:**

```ts
export interface TimelineFilter {
  show: 'mine' | 'private' | null;
  uploaded: 'day' | 'week' | 'month' | null;
  kind: 'photo' | 'video' | null;
}
export type FilterKey = keyof TimelineFilter;
export const NO_FILTER: TimelineFilter;
/** The panel's sections in order. `uploaders`: offered only to who may upload. */
export const FILTER_SECTIONS: readonly { key: FilterKey; values: readonly string[]; uploaders?: true }[];
export function parseFilter(params: { get(name: string): string | null }): TimelineFilter;
/** For the router: null takes a parameter away. */
export function filterParams(filter: TimelineFilter): Record<FilterKey, string | null>;
/** The conditions that are on, in the panel's order. */
export function activeConditions(filter: TimelineFilter): { key: FilterKey; value: string }[];

/** What the requests carry. */
export interface FilterQuery {
  owner?: 'me';
  visibility?: 'private';
  uploadedAfter?: string;
  kind?: 'photo' | 'video';
}
export function filterQuery(filter: TimelineFilter, now: Date): FilterQuery;

// TimelineApi
monthPage(month: string, cursor: string | null, query?: FilterQuery): Promise<TimelinePage>;
summary(query?: FilterQuery): Promise<TimelineSummary>;
// ViewerApi: the query goes with timeline neighbours only, never with an album's
neighbors(id: string, albumId?: string | null, query?: FilterQuery): Promise<ViewerNeighbors>;
```

- [ ] **Step 1: Write the failing tests:**

```ts
const from = (query: string) => parseFilter(new URLSearchParams(query));
it('reads the address and writes it back', () => {
  const filter = from('show=private&uploaded=week&kind=video');
  expect(filter).toEqual({ show: 'private', uploaded: 'week', kind: 'video' });
  expect(filterParams(filter)).toEqual({ show: 'private', uploaded: 'week', kind: 'video' });
  expect(filterParams(NO_FILTER)).toEqual({ show: null, uploaded: null, kind: null });
});
it('ignores what it does not know', () => {
  expect(from('show=all&uploaded=&kind=document&person=1')).toEqual(NO_FILTER);
});
it('turns conditions into request parameters', () => {
  const now = new Date('2026-12-25T12:00:00.000Z');
  const query = (text: string) => filterQuery(from(text), now);
  expect(query('')).toEqual({});
  expect(query('show=mine')).toEqual({ owner: 'me' });
  expect(query('show=private&kind=photo')).toEqual({ visibility: 'private', kind: 'photo' });
  expect(query('uploaded=day')).toEqual({ uploadedAfter: '2026-12-24T12:00:00.000Z' });
  expect(query('uploaded=week')).toEqual({ uploadedAfter: '2026-12-18T12:00:00.000Z' });
  expect(query('uploaded=month')).toEqual({ uploadedAfter: '2026-11-25T12:00:00.000Z' });
});
it('lists the conditions that are on in the panel’s order');
// from('kind=video&show=mine') → [{ key: 'show', value: 'mine' }, { key: 'kind', value: 'video' }]
```

- [ ] **Step 2: Run the spec.** Expected: FAIL, no such module.
- [ ] **Step 3: Implement** the module and the three API methods.
- [ ] **Step 4: Run the spec and `pnpm typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the timeline's filter as one description`.

---

### Task 3: The timeline's store applies a filter

**Files:**
- Modify: `gallery/data-access/timeline.store.ts`
- Test: `gallery/data-access/timeline.store.spec.ts`

**Interfaces:**
- Consumes: Task 2.
- Produces, on `TimelineStore`:

```ts
/** What the requests carry now; the viewer over the timeline uses the same. */
query: Signal<FilterQuery>;
/** Reads the timeline under `filter`. Does nothing when it is applied already. */
apply(filter: TimelineFilter): void;
```

`load()` keeps its meaning and uses the filter applied last (`NO_FILTER` at first).

- [ ] **Step 1: Write the failing tests** (a `describe('filter')`; `FakeApi.summary` and `monthPage` get the query as their last argument, and `FakeApi` a `family` set of ids left out of its answers when `query.visibility` is `private`):

```ts
const PRIVATE = { ...NO_FILTER, show: 'private' } as const;
it('sends the filter with the summary and the months', ...);
it('keeps the old photos until the new counts are in, and reads no month meanwhile', ...);
// hold the summary, apply(PRIVATE), want(['2024-03']): items unchanged, no monthPage call;
// release: months are fresh (`idle`, no items), then 2024-03 is read with { visibility: 'private' }
it('an answer to the old filter is dropped', ...);
// hold a month, apply(PRIVATE), release it after the new summary: none of its photos appear
it('the last of several quick changes wins, whatever order the answers come in', ...);
it('an upload that ends during the change brings no old photos back', ...);
// apply with the summary held, hub.notifyChanged(), release both: months hold only matching photos
it('a failed change shows an error and no photos; load tries the same filter again', ...);
it('a change clears the selection and stops gathering', ...);
it('the same filter again reads nothing', ...);
it('keeps the moment of `uploaded` while other conditions change', ...);
// apply uploaded=day, 10 min later add kind=video: the same uploadedAfter; off and on again: a new one
it('photos shown to the family leave a private timeline and its counts', async () => {
  // apply(PRIVATE), load 2024-03, setVisibility(['a'], 'family')
  expect(ids(store)).not.toContain('a');
  // the summary was read again
});
it('patchVisibility from the viewer does the same', ...);
it('making them private again reads the private timeline again and they are back', ...);
it('when the second 500 fail, those shown leave and the others stay', ...);
it('under other filters a photo shown to the family stays', ...); // show=mine
```

- [ ] **Step 2: Run the spec.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** A change of filter is a reading of the summary that, when it arrives, replaces the months instead of merging into them; a second request overtaking it (an upload, a recount) inherits that, as `reloading` is inherited now. Until it arrives `pump` starts nothing. A counter bumped by `apply` lets `read` drop pages asked for under an earlier filter: `epoch` alone is not enough, since its late pages are still shown. In `patchVisibility`, with `query().visibility === 'private'`: to `family` removes the photos and reads the summary again, to `private` calls `load()`.
- [ ] **Step 4: Run the spec.** Expected: PASS, the old tests included.
- [ ] **Step 5: Commit** `feat(web): the timeline's store applies a filter`.

---

### Task 4: The viewer follows the filter

**Files:**
- Modify: `gallery/data-access/viewer.store.ts`, `gallery/feature/viewer.page.ts`
- Test: `gallery/data-access/viewer.store.spec.ts`, `gallery/feature/viewer.page.spec.ts`

**Interfaces:**
- Consumes: `TimelineStore.query`, `ViewerApi.neighbors(id, albumId, query)`.
- Produces, on `ViewerStore`:

```ts
/** The timeline's filter; call before `show`. Another one forgets the neighbours. */
setFilter(query: FilterQuery): void;
/** Where the timeline goes on closing: the photo shown; one that left the filter gives way to the next, else the previous. */
landing: Signal<string | null>;
```

- [ ] **Step 1: Write the failing tests:**

```ts
// viewer.store.spec.ts
it('asks for neighbours by the filter, but not in an album', ...);
it('after a photo is shown to the family, its neighbours no longer lead back to it', ...);
// { visibility: 'private' }: show a, setVisibility('family'), show b → neighbors asked again for b
it('landing is the photo shown while it matches', ...);
it('landing is the next photo, else the previous, else the photo itself, once it stopped matching', ...);
// viewer.page.spec.ts (the fake timeline gets `query: signal<FilterQuery>({})`)
it('paging, Undo and closing a cold link keep the filter in the address', ...);
// open('/photos/a?show=private'), → : router.url is '/photos/b?show=private'; Esc: '/?show=private'
it('a photo shown to the family stays on the screen, and → goes to the next match', ...);
it('closing on a photo that left the filter reveals the next one', ...); // timeline.reveal called with 'b'
it('with no match left there are no arrows, and closing works', ...); // the last private photo
it('a photo that never matched opens from a link and pages into the matching ones', ...);
```

- [ ] **Step 2: Run both specs.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Every `navigate` to `path(id)` gets `queryParamsHandling: 'preserve'`; closing a cold link on the timeline navigates to `/` the same way. On destroy the page reveals `store.landing()`. The filter is set in the effect that shows the photo, before `show`.
- [ ] **Step 4: Run both specs.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the viewer pages by the timeline's filter`.

---

### Task 5: The panel and the conditions

**Files:**
- Create: `gallery/ui/filter-button.ts` (with `.html`, `.scss`), `filter-panel.ts` (with `.html`, `.scss`), `filter-chips.ts`; export the button, the chips and `FilterSection` from `gallery/ui/index.ts`
- Modify: `libs/web/ui/icons.json` (`filter_list`), then `pnpm icons:build`; `apps/web/src/i18n/gallery/en.json`, `ru.json`
- Test: `gallery/feature/filter-button.spec.ts` (component specs of `ui` live in `feature`, like `selection-bar.spec.ts`)

**Interfaces — Produces** (keys and values are plain strings: `ui` does not know `data-access`):

```ts
export interface FilterSection { key: string; values: readonly string[] }
export type Condition = { key: string; value: string };
// sk-filter-button: the button, and the panel it opens
sections = input.required<readonly FilterSection[]>();
active = input.required<readonly Condition[]>();
/** `value` null takes the condition off. */
changed = output<{ key: string; value: string | null }>();
cleared = output<void>();
// sk-filter-panel: the same inputs and outputs, and
done = output<void>();
// sk-filter-chips
active = input.required<readonly Condition[]>();
disabled = input(false);
removed = output<string>(); // the key
cleared = output<void>();
```

Texts, under `gallery.filter`:

| Key | en | ru |
| --- | --- | --- |
| `button` | Filter | Фильтр |
| `buttonActive` | Filter, {count, plural, one {# condition} other {# conditions}} | Фильтр, {count, plural, one {# условие} few {# условия} many {# условий} other {# условия}} |
| `active` | Filter conditions | Условия фильтра |
| `show.title` / `mine` / `private` | Whose / Mine / Private | Чьи / Мои / Личные |
| `uploaded.title` / `day` / `week` / `month` | Uploaded / Last 24 hours / Last week / Last month | Загружены / За сутки / За неделю / За месяц |
| `kind.title` / `photo` / `video` | Type / Photos / Videos | Тип / Фото / Видео |
| `chip.show.*`, `chip.kind.*` | as above | as above |
| `chip.uploaded.day` / `week` / `month` | Uploaded in the last 24 hours / 7 days / 30 days | Загружены за сутки / за неделю / за месяц |
| `remove` | Remove: {name} | Убрать: {name} |
| `clear` / `done` | Clear / Done | Сбросить / Готово |
| `none.title` / `none.clear` | Nothing found / Clear filter | Ничего не нашлось / Сбросить фильтр |

`data-test` hooks: `filter`, `filter-panel`, `filter-<key>-<value>`, `filter-clear`, `filter-done`, `filter-chip-<key>`, `filter-chips-clear`.

- [ ] **Step 1: Write the failing tests:**

```ts
it('offers the sections given, each as a named group of buttons', ...);
it('a choice is sent at once and the panel stays; the chosen one again takes it off', ...);
// click filter-show-mine → { key: 'show', value: 'mine' }; active → click again → { key: 'show', value: null }
it('the button says how many conditions are on, and has no number without any', ...);
it('opening moves the focus in; Done, Esc and a click outside close it and give the focus back', ...);
it('on a phone the panel is a bottom sheet with live choices', ...); // BreakpointObserver faked as in selection-bar.spec.ts
it('each condition is a button that says what it removes; Clear removes all', ...);
it('disabled conditions stay readable and cannot be pressed', ...);
it('has every text in en and ru, and no literal text', ...); // literalText, as in the other specs
```

- [ ] **Step 2: Run the spec.** Expected: FAIL.
- [ ] **Step 3: Implement.** One `ng-template` with `sk-filter-panel` serves both containers: `cdkConnectedOverlay` with a transparent backdrop and `cdkTrapFocusAutoCapture`, and `MatBottomSheet.open(template)` under 37.5em; a template keeps the choices live in both. The backdrop also keeps the page's own Delete and Esc away (`pageKey`). Choices are `matButton` `tonal` or `outlined` with `aria-pressed`, like the tags in Documents. If the window crosses 37.5em while open, close it. List the dynamic keys in a comment for transloco-keys-manager.
- [ ] **Step 4: Run the spec, then `pnpm i18n:check`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the filter panel and its conditions`.

---

### Task 6: The photos page

**Files:**
- Modify: `gallery/feature/timeline.page.ts`, `.html`, `.scss`; `gallery/feature/timeline-view.ts`
- Test: `gallery/feature/timeline.page.spec.ts`, `gallery/feature/timeline-view.spec.ts`

**Interfaces — Consumes:** `TimelineStore.apply` (Task 3), `parseFilter`, `filterParams`, `activeConditions`, `FILTER_SECTIONS` (Task 2), `sk-filter-button`, `sk-filter-chips` (Task 5).

- [ ] **Step 1: Write the failing tests.** `render` gets `url?: string` (default `/`); `fakeStore` gets `apply: vi.fn()`.

```ts
// timeline.page.spec.ts
it('applies the filter of the address before anything is read', ...);
// '/?show=private&uploaded=day' → apply({ show: 'private', uploaded: 'day', kind: null }) once; load not called
it('a choice changes the address in place', ...); // replaceUrl; the other conditions stay
it('Clear, and a plain link to /, bring the whole timeline back', ...); // apply(NO_FILTER)
it('tiles and Enter open the viewer with the filter in the address', ...);
it('nothing matches: Nothing found with Clear filter, not the empty archive', ...); // role=status
it('an empty archive has no Filter button; with a condition on it has', ...);
it('without asset:create Whose is not offered, but its condition from a link shows', ...);
it('while selecting the conditions stay and cannot be changed', ...); // chips disabled, no Filter button
it('a failed reading shows the error and neither message', ...);
// timeline-view.spec.ts
it('keeps the tiles where they are when the same heading changes its height', ...);
// a stubbed ResizeObserver reports the head 36px taller: the window moves by 36px; at the very top it stays 0
```

- [ ] **Step 2: Run both specs.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - The filter is a signal of the route's `queryParamMap`. `apply` runs in the constructor, so the viewer opened from a link finds `query` set, and in an effect for later changes, which also forgets `asked`. It replaces the constructor's `load()`.
  - A choice navigates with `queryParams: filterParams(next)`, `queryParamsHandling: 'merge'`, `replaceUrl: true`. Tile links and `keys.open` use `queryParamsHandling: 'preserve'`.
  - The heading row (or the selection bar) and the row of conditions share one sticky wrapper, which `TimelineView` measures. Its observer holds the tiles by the difference in height, as the swap of heading and bar does now.
  - The place needs nothing more: `heldTop` goes from the old layout to the new one, to the same month or the next older. Keep the old months until the new ones are in (Task 3), and add a test to `timeline-layout.spec.ts` only if a case is missing.
- [ ] **Step 4: Run all gallery specs.** Expected: PASS.
- [ ] **Step 5: Look at it** with `pnpm db:demo` data at 1440 and 375, light and dark, compact and large, en and ru: the panel, the sheet, all three conditions on, selecting with a filter on, nothing found, a failed reading. The button may shrink to its icon and number on a phone; the heading must not wrap or scroll sideways.
- [ ] **Step 6: Commit** `feat(web): filters on the photos page`.

---

### Task 7: A demo archive worth filtering, and the limits

**Files:**
- Modify: `apps/api/src/demo-plan.ts`, `apps/api/src/demo-archive.ts`, `CLAUDE.md` (the `db:demo` line)
- Test: `apps/api/src/demo-plan.spec.ts`

**Interfaces — Produces:** `DemoItem` gains `family: boolean`, `others: boolean`, `uploadedDaysAgo: number`.

- [ ] **Step 1: Write the failing test:**

```ts
it('mixes private and family photos, other people’s, and upload times', () => {
  const plan = demoPlan(50_000);
  const share = (test: (item: DemoItem) => boolean) => plan.filter(test).length / plan.length;
  expect(share((item) => item.family)).toBeCloseTo(0.4, 1);
  expect(share((item) => item.others)).toBeCloseTo(0.1, 1);
  expect(plan.every((item) => item.family || !item.others)).toBe(true);
  expect(share((item) => item.uploadedDaysAgo < 1)).toBeCloseTo(0.01, 2);
  expect(share((item) => item.uploadedDaysAgo < 30)).toBeCloseTo(0.05, 2);
  // An import holds photos of many years.
  const fresh = plan.filter((item) => item.uploadedDaysAgo < 1);
  expect(new Set(fresh.map((item) => item.takenAtLocal.slice(0, 4))).size).toBeGreaterThan(10);
});
```

- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement.** Draw the new values from a second `random` stream, so the dates and shapes stay as they are. `others` go to another member of the family who may upload; without one they stay the member's own. `createdAt` is the run's time less `uploadedDaysAgo`.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Measure** with 50,000 items in a database of its own, never the dev one, after `analyze`: the summary and the neighbours (of the newest, a middle and the oldest photo), 20 requests each, for every single condition and for `visibility=private` with the last 24 hours. Expected: the median within 300 ms. If one is over, add a partial index in a migration (`pnpm db:new`, then `pnpm db:types`), measure again, and say so in `backend.md`. Keep the numbers for the PR.
- [ ] **Step 6: Commit** `feat(api): the demo archive has family photos and upload times`.

---

### Task 8: End to end, documents, verification

**Files:**
- Create: `apps/web-e2e/tests/filters.spec.ts`
- Modify: `docs/architecture/frontend.md`, `docs/design/README.md`, `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`

- [ ] **Step 1: Write the scenarios** on `openLongTimeline`, after `sql` sets `created_at` to 60 days ago for all of the member's photos but those of July 1990 and July 1985 (outside the years `selection.spec.ts` counts across):

```ts
test('sorts out an import: filter, show a month to the family, Undo');
// Filter → Private, Last 24 hours → only July 1990 and 1985, 12 photos each, and the address says so
// the ring of July 1990, More, Show to family → only July 1985; Undo → both months
test('the viewer goes on through what is left');
// the first photo of July 1990, Show to family, → : the next one, ← is not back at the first;
// close: the address keeps the filter and the focus is on a tile of July 1990; make it private again
test('the filter survives a reload and Back, and Photos in the header clears it');
test('nothing found, then Clear filter'); // Videos
test('a filter chosen from the keyboard'); // Tab to Filter, Enter, choose, Esc: the focus is on Filter
```

- [ ] **Step 2: Run** `pnpm e2e`. Expected: PASS, old scenarios included, in `chromium-en` and `chromium-ru`.
- [ ] **Step 3: Update the documents.** `frontend.md`: a "Filters (A11c)" item in Gallery and viewer (the description of conditions, the address, the fixed moment, what leaves and comes back, the viewer). `design/README.md`: glossary rows Filter / Фильтр, Mine / Мои, Private / Личные; the filter leaves the "Not yet described" line. Roadmap: A11c settled with links to the design and this plan; deferred: "new to me", telling imports apart, filters in albums, documents and the trash.
- [ ] **Step 4: UI verification** as in `CLAUDE.md`: 1440 and 375, light and dark, compact and large, en and ru; the states of Task 6, Step 5, and the viewer opened from a filtered timeline.
- [ ] **Step 5: Run** `pnpm test`, `pnpm typecheck`, `pnpm build`, then `pnpm lint`. Expected: all pass.
- [ ] **Step 6: Commit** `test(web): end-to-end scenarios for filters` and `docs: filters on the photos page`.
