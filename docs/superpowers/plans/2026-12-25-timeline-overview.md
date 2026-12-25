# Overview by Year and Month Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The photos page gets Years and Months: a tile with a cover for every year and month, leading to that part of the timeline, and Back returns to where the person was.

**Architecture:** `GET /timeline/covers` picks a cover per year and month in one query over `matchingAssets`; nothing is stored. Years and Months are one new page, `OverviewPage`, with a store of its own that reads the summary and the covers side by side. The heading, the filter's logic and dropping files move out of `TimelinePage` so that both pages use them. The place to open at travels in the address (`at`); the place left behind is kept in the browser's history entry.

**Tech Stack:** NestJS, Kysely, PostgreSQL; Angular 22 signals, NgRx SignalStore, Material, Transloco; Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-25-timeline-overview-design.md`

## Global Constraints

- Additive to `/api/v1`; no migration. Only `asset:read` is needed.
- Cover order: the caller's own favorites → photos whose file names a camera → any photo → a video. Within the group: the day with the most photos and videos of the period, the later of equal days, the middle one in time. Only assets with a `thumb_512`.
- A cover never shows what the caller may not see or the filter leaves out.
- Addresses: `/years`, `/months`, with the filter's parameters unchanged beside them; `at=YYYY` or `at=YYYY-MM` is where a page opens. All photos stays `/`.
- Every press on a tile or the switch is a new history entry. A change of the filter replaces the entry, as today.
- The switch is three links in a `nav`, the current one with `aria-current="page"`, on a row of its own under 37.5em.
- No selection, tile size switch or scale on Years and Months.
- Tokens only; both size modes and themes; en and ru; no literal text in templates, `::ng-deep`, `!important`, `.mat-mdc-*`.
- Layers (Sheriff): `data-access` may not import `web-ui`; a feature's `ui` imports neither `web-core`, `data-access` nor the API client.
- API specs need `pnpm infra:up`; never two API runs at once. Lint after tests and builds. Run e2e with `env -u PORT -u HOST`.
- The owner's own family in `swarm_keeper` is never written to.
- Commits: Conventional Commits with the session's attribution lines.

`gallery/` is `libs/web/features/gallery/src/`. One API spec, from `apps/api`: `pnpm exec vitest run src/modules/assets/<name>.spec.ts`. One web spec, from `apps/web`: `pnpm exec ng test --watch=false --include=../../../libs/web/<path>.spec.ts`; a component spec needs a second `--include` of any other component spec.

## Review Focus

- The filter changes while covers of the earlier one are on their way: they never show. → Task 2.
- A cover's photo is trashed or hidden after the page was read: the tile shows the icon, not a broken picture. → Task 4.
- `at` names a month the filter leaves out, or is nonsense typed by hand: the page opens at the nearest older period, or at the top. → Tasks 3 and 5.
- Back from the timeline to a Months page that has to load again: it still ends at the place left. → Tasks 4 and 6.
- A keyboard user presses Enter on the switch: the focus stays on the switch of the new page. → Task 4.

---

### Task 1: Covers on the server

**Files:**
- Create: `apps/api/src/modules/assets/timeline-covers.service.ts`
- Modify: `timeline.controller.ts`, `assets.module.ts`, `openapi.ts` (same folder); regenerated `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`; `libs/web/api-client/src/index.ts` (export `TimelineCovers`)
- Test: `apps/api/src/modules/assets/timeline-covers.spec.ts`

**Interfaces — Produces:**

```ts
export interface TimelineCovers {
  years: { year: string; assetId: string }[];   // 'YYYY', newest first
  months: { month: string; assetId: string }[]; // 'YYYY-MM', newest first
}
class TimelineCoversService { covers(ctx: FamilyContext, query?: FilterQuery): Promise<TimelineCovers> }
// GET /timeline/covers, operationId getTimelineCovers, @ApiTimelineFilter(), schema TimelineCovers
```

- [ ] **Step 1: Write the failing tests.** Seed blobs and assets directly, as `timeline.spec.ts` does, with `camera`, `favorite` and `preview` (default true: a `thumb_512` row in `blob_derivative`) as options:

```ts
it('prefers the caller’s favorite, then a camera photo, then any photo, then a video', ...);
// one month; remove the winner each time: favorite video → camera photo → plain photo → plain video
it('takes the day with the most photos and videos, the later of equal days', ...);
// camera photos: 2 on the 3rd, 3 on the 10th, 3 on the 20th → from the 20th
it('counts the whole day, not only the group the cover comes from', ...);
// a camera photo on the 5th beside 4 plain ones, two camera photos on the 9th → the 5th's
it('takes the middle one in time, the earlier of two middles', ...); // 3 → 2nd; 4 → 2nd
it('chooses a year’s cover over the whole year', ...); // a favorite in March wins over a busier August
it('another member’s private photo and star change nothing', ...);
it('another family’s photos change nothing', ...);
it('leaves out documents, the trash and files without a preview; a period of only those is missing', ...);
it('follows every condition of the filter', ...); // owner, visibility, uploadedAfter, kind, favorite
it('refuses a malformed parameter', ...); // 400 INVALID_REQUEST { field: 'kind' }
it('a viewer may read them; without a session it is 401', ...);
```

- [ ] **Step 2: Run the spec.** Expected: FAIL, the route is 404.
- [ ] **Step 3: Implement** as one statement inside `FamilyDb.run`. The choice in SQL:

```sql
with seen as (            -- matchingAssets(trx, ctx, filter), left join photo_meta on blob_id
  select asset.id, asset.sort_at, asset.sort_at::date as day,
    count(*) over (partition by asset.sort_at::date) as busy,
    case when <isFavorite(ctx)> then 0
         when asset.kind = 'photo' and coalesce(camera_make, camera_model) is not null then 1
         when asset.kind = 'photo' then 2 else 3 end as grade,
    exists (<blob_derivative of asset.blob_id with kind 'thumb_512'>) as shown
), ranked as (            -- each asset once for its month and once for its year
  select id, sort_at, period,
    rank() over (partition by period order by grade, busy desc, day desc) as place
  from seen cross join lateral
    (values (to_char(sort_at, 'YYYY-MM')), (to_char(sort_at, 'YYYY'))) as p (period)
  where shown
), middle as (
  select id, period,
    row_number() over (partition by period order by sort_at, id) as n,
    count(*) over (partition by period) as total
  from ranked where place = 1
)
select period, id from middle where n = (total + 1) / 2 order by period desc
```

  A period of 4 characters is a year. Then `pnpm openapi && pnpm api-client:build`.
- [ ] **Step 4: Run** `timeline-covers.spec.ts` and `timeline.spec.ts`, then `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Measure** on a throwaway database `swarm_keeper_demo` with `pnpm db:demo` (50,000 items) and `photo_meta` rows inserted for nine photos in ten: `/timeline/covers` without a filter, with `favorite=true` and with `kind=photo`, 20 requests each, median. Expected: at most 500 ms. Over that: keep the statement's result, look at its plan, and report before changing the design. Drop the database and its `demo/<familyId>/` objects.
- [ ] **Step 6: Commit** `feat(api): covers for the years and months of the timeline`.

---

### Task 2: The overview's data in the web app

**Files:**
- Create: `gallery/data-access/overview.store.ts`, `gallery/data-access/periods.ts`
- Modify: `gallery/data-access/timeline-api.ts`, `index.ts`
- Test: `overview.store.spec.ts`, `periods.spec.ts`

**Interfaces — Produces:**

```ts
// timeline-api.ts
covers(query?: FilterQuery): Promise<TimelineCovers>;
// periods.ts
export interface Period { key: string; photos: number; videos: number } // 'YYYY' or 'YYYY-MM'
export interface Year extends Period { months: Period[] }
export function yearsOf(months: readonly TimelineMonth[]): Year[]; // newest first, as given
/** `key` itself, else the newest one older than it, else the oldest; null when there are none. A year matches its newest month, a month its year. */
export function nearestPeriod(keys: readonly string[], key: string): string | null;
// overview.store.ts, provided by the page
OverviewStore: {
  years: Signal<Year[]>;
  covers: Signal<ReadonlyMap<string, string>>; // Period.key → asset id
  loaded: Signal<boolean>; error: Signal<boolean>; coversError: Signal<boolean>;
  apply(filter: TimelineFilter): void; // reads both with one query object
  load(): void;                        // again, after an error
  retryCovers(): void;
}
```

- [ ] **Step 1: Write the failing tests:**

```ts
// periods.spec.ts
it('adds months up to years', ...); // 2026: 2 months 10+2 photos, 1 video
it('finds the nearest period', ...);
// ['2026-12','2021-08','2021-06','1978-05']: '2021-08'→itself; '2021-07'→'2021-06'; '2021'→'2021-08'; '1970'→'1978-05'; '2030'→'2026-12'
// ['2026','2021']: '2021-08'→'2021'; '2023-01'→'2021'; []→null
// overview.store.spec.ts
it('shows the counts before the covers arrive', ...);
it('covers that fail leave the tiles; retryCovers reads only them', ...);
it('a summary that fails is an error; load reads both again', ...);
it('what is shown stays until the new counts are in, and covers of the earlier filter never show', ...);
// apply(A), apply(B); A's covers answer last → covers are B's; while B's are on the way the map is empty once B's counts show
it('an answer to an earlier filter is dropped, whichever order they come in', ...);
it('reads again when an upload has finished, at most every REFRESH_MS', ...); // UploadHub.changed
```

- [ ] **Step 2: Run the specs.** Expected: FAIL, the modules do not exist.
- [ ] **Step 3: Implement.** Keep the timers and the first-run guard as `TimelineStore`'s `withHooks` has them.
- [ ] **Step 4: Run the specs.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the overview's data: years, months and their covers`.

---

### Task 3: What both pages share, and the timeline opening at a place

**Files:**
- Create: `gallery/feature/photos-filter.ts`, `photos-drop.ts`, `photos-place.ts`, `photos-heading.ts`; `gallery/ui/level-switch.ts`, `gallery/ui/nothing-matches.ts`
- Modify: `gallery/feature/timeline.page.ts`, `.html`, `.scss`; `gallery/ui/index.ts`; `apps/web/src/i18n/gallery/en.json`, `ru.json`
- Test: `photos-place.spec.ts`, `level-switch.spec.ts` (both in `gallery/feature/`), `timeline.page.spec.ts`

**Interfaces — Produces:**

```ts
// photos-filter.ts — moved from TimelinePage; create in an injection context
export type Level = 'years' | 'months' | 'all';
export const LEVEL_PATH: Record<Level, string>; // '/years', '/months', '/'
export class PhotosFilter {
  constructor(level: Signal<Level>);
  readonly value: Signal<TimelineFilter>; readonly conditions; readonly sections;
  change(change: ConditionChange): void; clear(): void; // stay on the level, replaceUrl, drop `at`
}
// photos-drop.ts — over, drop and handOver, moved from TimelinePage
export class PhotosDrop { over(event: DragEvent): void; drop(event: DragEvent): Promise<void>; take(files: File[]): Promise<void> }
// photos-place.ts
export interface HeldPlace { at: string; part: number } // part: 0–1 of the month's block or of the tile's height
/** The place left in this history entry, else the address's `at` with part 0, else null. */
export function openingPlace(): HeldPlace | null; // injection context; `at` must match /^\d{4}(-(0[1-9]|1[0-2]))?$/
/** Writes the current place into the history entry whenever the person leaves it. Injection context. */
export function keepPlace(current: () => HeldPlace | null): void;
// level-switch.ts (ui)
// <sk-level-switch [level] [at] [focused]>; at: string | null; focused: focus the current link once rendered
// links: data-test="level-years|level-months|level-all", queryParams { at }, queryParamsHandling 'merge', state { switched: true }
// years: at.slice(0, 4); months and all: at as it is
// nothing-matches.ts (ui): <sk-nothing-matches (cleared)>, keeps data-test timeline-none and none-clear
// photos-heading.ts: <sk-photos-heading [filter] [level] [at] [filterable] [switchable]>, the tile size switch as content; focusFilter(): void
```

- [ ] **Step 1: Write the failing tests:**

```ts
// photos-place.spec.ts
it('opens at the address’s month or year, and at the place left before that', ...);
it('ignores a malformed at', ...); // '2021-13', 'x', '' → null
it('keeps the place in the entry being left, and the entry’s other state with it', ...); // push, then location.back()
// level-switch.spec.ts
it('marks the current level and carries the filter and the place', ...);
// level all, at 2021-08, ?favorite=yes → /years?favorite=yes&at=2021, /months?favorite=yes&at=2021-08
it('takes the focus when it was reached from the switch', ...);
// timeline.page.spec.ts
it('opens at the month in the address, once the months are known', ...);
it('opens at the nearest older month when the filter leaves it out', ...);
it('changing the filter drops at', ...);
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Move** the filter, dropping, the heading and the "nothing matches" block out of `TimelinePage` with no change in behaviour. Run `timeline.page.spec.ts`: every old test passes unchanged.
- [ ] **Step 4: Implement the place.** `keepPlace` listens for `NavigationStart` with an `imperative` trigger and uses `Location.replaceState` with `{ ...getState(), held }`. The timeline jumps with its own `jump` once `store.loaded()`, one time, through `nearestPeriod`; its current place is `current()`.
- [ ] **Step 5: Add the texts:**

| Key (`gallery.`) | en | ru |
| --- | --- | --- |
| `levels.label` | Years, months or all photos | Годы, месяцы или все фото |
| `levels.years` | Years | Годы |
| `levels.months` | Months | Месяцы |
| `levels.all` | All photos | Все фото |

- [ ] **Step 6: Run** all gallery specs and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 7: Commit** `refactor(web): the photos page's heading, filter and drop stand on their own`, then `feat(web): the timeline opens at a month`. The switch is rendered only from Task 4 on, so no commit links to a page that does not exist.

---

### Task 4: The Years and Months page

**Files:**
- Create: `gallery/feature/overview.page.ts`, `.html`, `.scss`; `gallery/ui/period-card.ts`, `.html`, `.scss`
- Modify: `gallery/feature/gallery.routes.ts`; `gallery/ui/month-name.ts`; `gallery/ui/index.ts`; `gallery/feature/timeline.page.html` (the switch); `apps/web/src/app/shell/shell.ts`; `apps/web/src/i18n/gallery/en.json`, `ru.json`
- Test: `gallery/feature/overview.page.spec.ts`, `gallery/feature/period-card.spec.ts`, `gallery/feature/timeline.page.spec.ts`, `apps/web/src/app/shell/shell.spec.ts`

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces:

```ts
// gallery.routes.ts: before the empty path, one route for both, so that switching between them keeps the page
{ matcher: /* exactly one segment, 'years' or 'months', as the parameter `level` */, loadComponent: OverviewPage }
// month-name.ts
export function monthOnly(month: string, lang: string): string; // '2021-08' → 'August', 'Август'
// period-card.ts (ui): <a sk-period-card> with inputs name, year: string | null, photos, videos, cover: string | null, lang
// data-test: overview, year-card, month-card, overview-year (heading), covers-failed, covers-retry
// shell.ts: navSection('/years') and navSection('/months') are 'photos'; isWide follows
```

- [ ] **Step 1: Write the failing tests:**

```ts
// overview.page.spec.ts
it('years: a tile per year with its counts, leading to its months', ...); // /months?at=2021
it('months: tiles under year headings, leading to the timeline', ...);    // /?at=2021-08
it('keeps the filter in every link', ...);
it('shows captions first and covers when they arrive', ...);
it('covers failed: a note with Retry, the tiles still lead on', ...);
it('counts failed: the timeline’s message with Retry', ...);
it('nothing matches: the message, and Clear filter stays on the level', ...);
it('an empty archive goes to the timeline, whose message it is', ...); // replaceUrl '/'
it('switching between Years and Months keeps the page and reads nothing again', ...);
it('opens at the place in the address once the counts are in', ...); // scrollIntoView on the right element
it('has no selection, tile size or scale', ...);
it('files dropped here upload as on the timeline', ...);
it('templates have no literal text', ...); // literalText, both templates
// timeline.page.spec.ts
it('the switch names the month on the screen', ...);
it('has no switch for one month, but keeps it when a filter leaves one', ...);
// period-card.spec.ts
it('is named by its month, year and counts; the cover is decorative', ...); // link name "August 2021 160 photos", img alt=""
it('shows the icon without a cover, and when the picture does not load', ...);
it('says photos and videos as the month headings do', ...);
// shell.spec.ts
it('years and months belong to Photos and use the whole window', ...);
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The card follows `album-card.scss`: a square cover with `radius-md`, `object-fit: cover`, `loading="lazy"`, `/api/v1/assets/<id>/thumb?size=512`, the `photo_library` icon without one (add it to `icons.json` and run `pnpm icons:build` if it is not registered). The year is in the link's text, hidden visually with `cdk-visually-hidden`.
  - On the timeline the switch shows when the archive has two months or more; under a filter it goes by the last count without one, and shows when there was none. On Years and Months it always shows.
  - The grid is the one of `albums.page.scss`, by `--fa-album-card`. The heading sticks as in the timeline.
  - Opening: a year's heading or card goes to the top under the sticky heading (`scroll-margin-block-start`), a month's card to the middle; a place left behind puts its card back at the same fraction. The place is the first card whose lower edge is below the sticky heading, looked for on scroll once per frame.
  - Errors use the timeline's keys `gallery.loadError` and `gallery.retry`; the new key is `gallery.overview.coversFailed`: "Couldn't load the covers." / «Не удалось загрузить обложки.»
- [ ] **Step 4: Run** all gallery and shell specs, `pnpm typecheck`, `pnpm lint`. Expected: PASS.
- [ ] **Step 5: Look at it** at 1440 and 375, light and dark, compact and large, en and ru, on a database of its own with the demo archive: Years, Months, the timeline's heading with the switch, loading (covers held back), covers failed, nothing matches, a period without a preview, keyboard focus on a tile and on the switch, "September" and «Сентябрь» at 375 in large mode. Controls in the heading share one height; nothing clips or scrolls sideways.
- [ ] **Step 6: Commit** `feat(web): photos by year and month`.

---

### Task 5: End to end, and the documents

**Files:**
- Create: `apps/web-e2e/tests/overview.spec.ts`
- Modify: `docs/architecture/backend.md` (the covers route and rule, beside the summary), `docs/architecture/frontend.md` (the routes table, the overview, `at` and the place in the history), `docs/design/README.md` (glossary: "Years · Months · All photos / Годы · Месяцы · Все фото — How closely the photos page looks at the archive"), `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A11f settled and deferred)

- [ ] **Step 1: Write the scenarios** on `openLongTimeline` (July of 1978–2026, twelve photos each):

```ts
test('from a year to its photos, and Back all the way', ...);
// level-years → card 1990 → heading 1990 in the viewport → its July → photos of July 1990 visible;
// back → Months with 1990 in the viewport; back → Years; back → the timeline
test('from the timeline to the month on the screen', ...); // goTo 2010, level-months → 2010 in the viewport; level-years → 2010
test('the filter holds on every level', ...);              // a photo of 1990 and one of 1985 starred, ?favorite=yes → 2 year cards, 2 month cards, 2 photos
test('a reload stays on Months', ...);
test('an address with a month that is not there opens at the nearest older one', ...); // /?at=2010-03 → July 2009
test('the keyboard keeps its place on the switch', ...);   // Enter on level-months from the timeline → focus on level-months
test('covers are real pictures', ...);                     // upload two photos, wait until done → the year's card has a loaded img
```

- [ ] **Step 2: Run `pnpm e2e`.** Expected: PASS, the old scenarios included, in en and ru.
- [ ] **Step 3: Update the documents.**
- [ ] **Step 4: Run** `pnpm test`, `pnpm typecheck`, `pnpm build`, then `pnpm lint`. Expected: all exit 0.
- [ ] **Step 5: Commit** `test(web): end-to-end scenarios for the overview` and `docs: the overview by year and month`.

---

### Task 6: The whole path on a large archive

**Files:** none new; fixes go to the file at fault, each with a test.

- [ ] **Step 1: On the demo archive** (50,000 items, 1978–2026, a throwaway database) in Chromium at 1440 and 375: Years → 1985 → a month → Back → Back, then the timeline deep in 2009 → Months → Back. Expected: each step ends where the spec says; Back lands within one row of the place left, also when the page had to load again.
- [ ] **Step 2: Compare the timeline's opening** with `main` on the same database, five loads each, median time to the first tiles. Expected: no more than 10% slower, and no request for covers from `/`.
- [ ] **Step 3: Drop the database** and its `demo/<familyId>/` objects. Commit fixes, if any, as `fix(web): …`.
