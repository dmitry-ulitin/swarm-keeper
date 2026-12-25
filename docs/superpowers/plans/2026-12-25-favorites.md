# Favorites Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every member marks photos and videos as their own favorites, on tiles, in the viewer or several at once, and the photos page's filter leaves only those.

**Architecture:** A `favorite` row per user and asset; the timeline's rows, the details and the filter read it for the caller only. In the web app one root service, `FavoriteMarks`, sends the marks in order and tells the timeline, album and viewer stores what to show; the stores only listen. The condition is one more entry in `timeline-filter.ts`.

**Tech Stack:** NestJS, Kysely, PostgreSQL; Angular 22 signals, NgRx SignalStore, Material, Transloco; Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-25-favorites-design.md`

## Global Constraints

- Additive to `/api/v1`. Marking needs only `asset:read`: every role marks its own.
- No answer, count or error tells about another member's stars. No audit event, and `asset.updated_at` does not change.
- `POST /assets/favorite` takes `{ ids, favorite }`, 1–500 ids, all or nothing; unseen, deleted or a document: `404 NOT_FOUND { id }`.
- Query parameter `favorite=true`; address `favorite=yes`. The section comes first in the panel and has no `uploaders` flag.
- The star changes at once and goes back with a message on failure.
- On a touch screen and while selecting, the star on a tile is only a mark.
- `accent` for the star, on the `scrim` backing of the other marks; tokens only; both size modes and themes; en and ru; no `::ng-deep`, `!important`, `.mat-mdc-*`.
- Layers (Sheriff): `data-access` may not import `web-ui`; a feature's `ui` imports neither `web-core`, `data-access` nor the API client.
- API specs need `pnpm infra:up`; never two API runs at once. Lint after tests and builds. Run e2e with `env -u PORT -u HOST`.
- Commits: Conventional Commits with the session's attribution lines.

`gallery/` is `libs/web/features/gallery/src/`. One API spec, from `apps/api`: `pnpm exec vitest run src/modules/assets/<name>.spec.ts`. One web spec, from `apps/web`: `pnpm exec ng test --watch=false --include=../../../libs/web/<path>.spec.ts`; a component spec needs a second `--include` of any other component spec.

## Review Focus

- One star pressed several times quickly over a slow connection: the screen and the server end with the last press. → Task 3.
- A month being read while a mark is on its way: the old star does not come back. → Task 3.
- Over 500 selected and the second request fails, or one photo is gone meanwhile: what was marked is marked, the rest stays selected. → Task 3.
- A photo looked at in the viewer, closed, starred on its tile and opened again: the viewer shows the star. → Task 4.
- A portrait photo in small tiles (about 67px wide): the ring, the lock and the star do not overlap. → Tasks 5 and 6.

---

### Task 1: Marking on the server

**Files:**
- Create: `apps/api/migrations/<stamp>_favorites.ts` (`pnpm db:new favorites`), `apps/api/src/modules/assets/favorite.service.ts`, `favorite.controller.ts`
- Modify: `assets.module.ts`, `openapi.ts` (same folder), `archive-tables.spec.ts` (`favorite` joins `ARCHIVE_TABLES` and its seed); regenerated `src/database/schema.ts`
- Test: `apps/api/src/modules/assets/favorite.spec.ts`

**Interfaces — Produces:**

```ts
// table favorite: family_id → organization, user_id → user on delete cascade,
// asset_id → asset on delete cascade, marked boolean not null, updated_at timestamptz default now();
// primary key (user_id, asset_id); index on asset_id; enable_family_rls('favorite')
export function parseFavoriteInput(body: unknown): { ids: string[]; favorite: boolean }; // 400 field 'ids' | 'favorite'
class FavoriteService { set(ctx: FamilyContext, ids: string[], favorite: boolean): Promise<{ changed: string[] }> }
// POST /assets/favorite, operationId setAssetFavorite, schemas FavoriteInput and FavoriteResult
```

- [ ] **Step 1: Write the failing tests** with `peopleKit`; read rows through `FamilyDb.run`:

```ts
it('marks and takes off; changed names only what changed', ...);
// [a, b] true → [a, b]; again → []; [a] false → [a]; [c] false, never marked → [] and no row
it('every role marks what it sees', ...); // owner, admin, member, viewer → 200
it('two members’ stars on one photo are separate', ...);
it('refuses all when one id is unseen, deleted, a document or another family’s', ...); // 404 { id }, nothing marked
it('takes 500 ids and refuses 501, none, and a favorite that is not a boolean', ...); // 400 field ids / ids / favorite
it('writes no audit event and leaves asset.updated_at alone', ...);
it('taking off keeps the row with marked false and a newer updated_at', ...);
it('a star goes with a photo deleted forever, and with the account', ...);
```

- [ ] **Step 2: Run the spec.** Expected: FAIL, the route is 404.
- [ ] **Step 3: Implement.** Check the ids with `visibleAssets` limited to `photo` and `video`. Marking is one `insert … on conflict (user_id, asset_id) do update … where not favorite.marked returning asset_id`; taking off is an `update … where marked`. Then `pnpm db:migrate && pnpm db:types`.
- [ ] **Step 4: Run `favorite.spec.ts` and `archive-tables.spec.ts`; undo and reapply the migration** (`pnpm db:migrate:down && pnpm db:migrate`). Expected: PASS, and no change in `schema.ts` after a second `pnpm db:types`.
- [ ] **Step 5: Commit** `feat(api): members mark their own favorites`.

---

### Task 2: Favorites in the timeline, the details and the filter

**Files:**
- Modify: `apps/api/src/modules/assets/timeline-filter.ts`, `timeline.service.ts`, `details.service.ts`, `trash/trash.service.ts`, `openapi.ts`; regenerated `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`; web fixtures that build a `TimelineItem` or `AssetDetails` (`favorite: false`)
- Test: `timeline.spec.ts`, `details.spec.ts`, `trash/trash.spec.ts`, `apps/api/src/modules/albums/album-assets.spec.ts`

**Interfaces:**
- Consumes: the `favorite` table and `POST /assets/favorite` (Task 1).
- Produces: `TimelineItem.favorite: boolean` and `AssetDetails.favorite: boolean`, required in OpenAPI, always false in the trash; `TimelineFilter.favorite: boolean` on the server (`NO_FILTER.favorite = false`), from `favorite=true`.

- [ ] **Step 1: Write the failing tests:**

```ts
// timeline.spec.ts
it('items say what is the caller’s own favorite, in the timeline, one asset and an album', ...); // another member's star → false
it('favorite=true narrows the page, the summary and combines with owner, visibility, kind and month', ...); // counts and ratio match the pages
it('a photo hidden by its owner leaves another’s favorites and counts, and comes back starred', ...);
it('the same through the trash; items in the trash say false', ...);
it('a photo made a document leaves favorites and comes back starred', ...);
it('refuses favorite=false, favorite=1, an empty one and one given twice', ...); // 400 { field: 'favorite' }, all three routes
// details.spec.ts
it('details carry favorite for the caller', ...);
it('neighbors follow favorite=true, also from a photo that is not a favorite', ...);
```

- [ ] **Step 2: Run the specs.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement** with one helper in `timeline-filter.ts`, an `exists` on `favorite` by `asset.id`, `ctx.userId` and `marked`, used by the filter, `timelineItems` and the details. Then `pnpm openapi && pnpm api-client:build`, and fix the web fixtures.
- [ ] **Step 4: Run** the four specs, `pnpm typecheck`, and all web unit tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): the timeline, the details and the filter know favorites`.

---

### Task 3: The marks in the web app's data

**Files:**
- Create: `gallery/data-access/favorite-marks.ts`
- Modify: `gallery/data-access/timeline-api.ts`, `timeline-filter.ts`, `timeline.store.ts`, `album.store.ts`, `index.ts`; `goneId` and `chunks` move out of `timeline.store.ts` if `favorite-marks.ts` would otherwise import the store
- Test: `favorite-marks.spec.ts`, `timeline-filter.spec.ts`, `timeline.store.spec.ts`, `album.store.spec.ts`

**Interfaces — Produces:**

```ts
// timeline-api.ts
setFavorite(ids: string[], favorite: boolean): Promise<FavoriteResult>;
// favorite-marks.ts
/** `shown`: pressed, not sent yet; `saved`; `undone`: refused, `favorite` is what the server has; `gone`: there are no such photos any more. */
export type FavoriteStep = 'shown' | 'saved' | 'undone' | 'gone';
export type FavoriteListener = (ids: readonly string[], favorite: boolean, step: FavoriteStep) => void;
@Injectable({ providedIn: 'root' }) export class FavoriteMarks {
  /** Until the caller's injection context is destroyed. */
  listen(listener: FavoriteListener): void;
  /** Tells `shown` at once, then sends in the order of calls. Returns the ids saved; a failure rethrows after `undone`. */
  set(ids: readonly string[], favorite: boolean): Promise<string[]>;
}
// timeline-filter.ts
TimelineFilter.favorite: 'yes' | null; // FILTER_SECTIONS[0] = { key: 'favorite', values: ['yes'] }
FilterQuery.favorite?: true;
export function sameFilter(a: TimelineFilter, b: TimelineFilter): boolean; // over FILTER_SECTIONS
// TimelineStore and AlbumStore
allFavoriteSelection: Signal<boolean>; // something is selected and all of it is a favorite
/** Marks the selection, and leaves selected only what is not `favorite` yet. A failure rethrows. */
starSelected(favorite: boolean): Promise<string[]>;
```

Rules of `FavoriteMarks`: one queue, a request starts when the one before has answered; at most `MAX_IDS` per request; `404 { id }` tells `gone` for that id and sends the rest again. A press superseded by a later one on the same photo tells neither `saved` nor `undone`. When the last press on a photo fails, `undone` carries what the server confirmed last, not simply the opposite.

What the stores do:

| Step | Timeline | Timeline under `favorite` | Album |
| --- | --- | --- | --- |
| `shown` | patch items and the selection, `epoch++` | off: `removeLocally`; on: nothing | patch |
| `saved` | the same again | off: `removeLocally` and `refreshSummary`; on: `load` | patch |
| `undone` | the same with the value given | `load` | patch |
| `gone` | `removeLocally`, `refreshSummary` | the same | `drop` |

- [ ] **Step 1: Write the failing tests:**

```ts
// favorite-marks.spec.ts, a TimelineApi whose answers the test releases
it('shows at once and sends one request at a time, in order', ...);
it('on, off, on while the first is on its way: three requests in order, one saved with true', ...);
it('the first press fails after the second: undone is not told, the second decides', ...);
it('the last press fails: undone with what was saved before it', ...); // on saved, off fails → undone true; on fails, off fails → undone false
it('501 ids go in two requests; the second fails: 500 saved, one undone, and it rethrows', ...);
it('a photo gone meanwhile is told as gone and the others are saved', ...);
it('a destroyed listener is not called', ...);
// timeline-filter.spec.ts
it('favorite=yes to a condition, to the request favorite: true, and back; other values are ignored', ...);
// timeline.store.spec.ts
it('a star shows on the tile and in the selection at once', ...);
it('a month read while the mark is on its way is read again and keeps the star', ...);
it('under favorite an unmarked photo leaves at once, the counts follow, and marking it again brings it back', ...);
it('under favorite a refused unmarking brings the photo back', ...);
it('starSelected clears the selection; after a failure only what is not marked stays', ...); // 501, second refused
it('another favorite condition is another filter', ...); // apply reads again
// album.store.spec.ts
it('a star shows on the tile; starSelected as in the timeline; a photo that is gone leaves the album', ...);
```

- [ ] **Step 2: Run the four specs.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** `apply` and the page's filter signal compare with `sameFilter`, so a later condition cannot be forgotten there. The panel shows the new section from here on: add the `gallery.filter.*` texts of Task 5's table, and list the keys where `filter-panel.ts` and `filter-chips.ts` list theirs. Replace the literals of `TimelineFilter` in the specs.
- [ ] **Step 4: Run all gallery specs.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): marks of favorites reach every store`.

---

### Task 4: The viewer's store

**Files:**
- Modify: `gallery/data-access/viewer.store.ts`
- Test: `gallery/data-access/viewer.store.spec.ts`

**Interfaces:**
- Consumes: `FavoriteMarks.listen`, `FilterQuery.favorite` (Task 3), `AssetDetails.favorite` (Task 2).
- Produces: `details().favorite` follows the marks; `landing` treats `query().favorite && !details().favorite` as having left the filter. No new method: pages mark through `FavoriteStar` (Task 6).

- [ ] **Step 1: Write the failing tests:**

```ts
it('a mark shows on the photo on screen, and goes back when refused', ...);
it('a photo seen before and marked elsewhere is asked for again', ...); // show a, show b, mark a, show a → details asked twice
it('details asked for before the mark was saved do not bring the old star back', ...);
it('under favorite the neighbours of the photo on screen are read again once a mark is saved', ...); // old arrows stay until then
it('Undo of showing a photo to the family reads the neighbours of the photo now on screen again', ...);
// { visibility: 'private' }: p1, x, p2; share x, show p2 (previous p1), private x → previous becomes x
it('neighbours read again for a photo already left are dropped', ...);
it('landing gives way to the next photo once the star is off under favorite', ...);
it('without a filter a mark reads no neighbours', ...);
```

- [ ] **Step 2: Run the spec.** Expected: FAIL.
- [ ] **Step 3: Implement** one `refreshNeighbors()`: clears the neighbour cache, reads those of the photo shown, and puts them in place if it is still shown; a failure keeps the old ones. `patchVisibility` calls it under a `visibility` filter, the listener under `favorite` on `saved` and `undone`. The listener patches the shown details and drops the others from the cache on every step.
- [ ] **Step 4: Run the spec and `viewer.page.spec.ts`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the viewer follows favorites, and its arrows an Undo`.

---

### Task 5: The star on a tile, its key, and the selection's action

**Files:**
- Modify: `libs/web/ui/icons.json` (`star`, `star-fill`), `libs/web/ui/scripts/build-icons.mjs` (quote the keys: `star-fill` is not an identifier), then `pnpm icons:build`; `libs/web/ui/src/tiles/photo-tile.{ts,html,scss}`, `tile-keys.ts`; `gallery/ui/selection-bar.{ts,html}`; en and ru texts of `tiles` and `gallery`
- Test: `photo-tile.spec.ts`, `tile-keys.spec.ts`, `gallery/feature/selection-bar.spec.ts`

**Interfaces — Produces:**

```ts
// TileView
favorite?: boolean;
// PhotoTile
/** The star can be pressed. A favorite shows it anyway. */
starrable = input(false);
starred = output<void>();
// KeyPage; F (event.code 'KeyF', whatever the layout) on a tile, not on key repeat
star?: (id: string) => void;
// SelectionBar
canFavorite = input(false);
allFavorite = input(false);
favorite = output<boolean>(); // what to set
```

| Key | en | ru |
| --- | --- | --- |
| `tiles.favorite` (the mark) | Favorite | В избранном |
| `tiles.addFavorite`, `gallery.selection.favorite`, `gallery.viewer.favorite` | Add to favorites | В избранное |
| `tiles.removeFavorite`, `gallery.selection.unfavorite`, `gallery.viewer.unfavorite` | Remove from favorites | Убрать из избранного |
| `gallery.filter.favorite.title` | Favorites | Избранное |
| `gallery.filter.favorite.yes` | Favorites only | Только избранное |
| `gallery.filter.chip.favorite.yes` | Favorites | Избранное |
| `gallery.favorites.removed` | Removed from favorites: {count} | Убрано из избранного: {count} |
| `gallery.favorites.failed` | Could not change favorites. Try again | Не удалось изменить избранное. Попробуйте ещё раз |

Add a key in the task that uses it (`i18n:check` refuses unused ones): the filter's came with Task 3, the viewer's and `gallery.favorites.*` go to Task 6.

- [ ] **Step 1: Write the failing tests:**

```ts
// photo-tile.spec.ts
it('a favorite carries the star, last beside the lock', ...); // data-test tile-favorite, role=img, named
it('a starrable tile has a star button that says what it does and never opens or selects', ...);
// data-test tile-star, tabindex -1; the click is default-prevented and does not reach the link; starred once, toggled never
it('neither a favorite nor starrable: no star', ...);
// tile-keys.spec.ts
it('F stars the focused tile, on a Russian layout too; not with Ctrl, nor held down', ...); // key 'а', code 'KeyF'
// selection-bar.spec.ts
it('More offers Add to favorites, or Remove when all are favorites', ...); // selection-favorite → true | false
it('More is there when favorites are all it has', ...); // a viewer's selection
```

- [ ] **Step 2: Run the three specs.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - The star is the last of `.marks`: a button while `starrable`, else a `mark` when favorite. Not yet a favorite: outlined, `on-viewer`, out of sight until the pointer is over the tile or its link has the keyboard focus. A favorite: `star-fill` in `accent`.
  - It takes presses only inside `@media (hover: hover)`; elsewhere `pointer-events: none` lets the tap reach the link.
  - The button is as big as the check ring. The tile is an inline-size container: where the ring and three marks do not fit in a row, `.marks` stands in a column with the star at the top.
- [ ] **Step 4: Run the specs and `pnpm i18n:check`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): a star on tiles and in the selection`.

---

### Task 6: The pages

**Files:**
- Create: `gallery/feature/favorite-star.ts`
- Modify: `gallery/feature/timeline.page.{ts,html}`, `album.page.{ts,html}`, `viewer.page.{ts,html,scss}`; the texts of Task 5's table left for here
- Test: `favorite-star.spec.ts`, `timeline.page.spec.ts`, `album.page.spec.ts`, `viewer.page.spec.ts`, `filter-button.spec.ts`

**Interfaces:**
- Consumes: everything Tasks 3–5 produce.
- Produces:

```ts
@Injectable({ providedIn: 'root' }) export class FavoriteStar {
  /**
   * Marks `ids` and says so when it fails. `undo`: they leave the page's filter with the star, so
   * a message offers to bring them back; it shows at once, and goes when the star is set again.
   */
  set(ids: readonly string[], favorite: boolean, undo: boolean): Promise<void>;
  /** The same for a selection: `run` marks it and returns the ids that changed. */
  forSelection(run: () => Promise<string[]>, favorite: boolean, undo: boolean): Promise<void>;
}
```

- [ ] **Step 1: Write the failing tests:**

```ts
// favorite-star.spec.ts
it('says nothing when it works, and says so when it fails or the photo is gone', ...);
it('with undo: a message at once, and Undo marks the same photos again', ...);
it('setting the star again takes the message away', ...);
// timeline.page.spec.ts
it('the star on a tile marks it, F on the focused tile too; without opening it', ...);
it('undo is offered only under the Favorites condition', ...);
it('while selecting tiles are not starrable and F does nothing', ...);
it('the selection’s action marks it all, or takes off when all are favorites', ...);
it('a viewer has the star, the action and the Favorites section', ...); // permissions: ['asset:read']
it('/?favorite=yes applies { favorite: "yes" } with the other conditions off', ...);
// album.page.spec.ts
it('stars tiles and selections, and never offers Undo', ...);
// viewer.page.spec.ts
it('the star is in the bar, pressed for a favorite; F does the same, not in a field', ...); // viewer-favorite, aria-pressed
it('under favorite the photo stays on screen, → goes to the next favorite, and Undo keeps the photo shown', ...);
it('no star before the details are in', ...);
// filter-button.spec.ts
it('Favorites comes first, for whoever may not upload too', ...);
```

- [ ] **Step 2: Run the five specs.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** In the viewer the star stands right after the date, outside `.wide`, so it never moves to More; filled in `accent` for a favorite. Its F joins `KEYS` by `event.code`. `undo` is `timeline.query().favorite === true && !favorite`; never in an album.
- [ ] **Step 4: Run all gallery and `libs/web/ui` specs.** Expected: PASS.
- [ ] **Step 5: Look at it** at 1440 and 375, light and dark, compact and large, en and ru: tiles plain, under the pointer, with keyboard focus, favorite, favorite and private, selected; portrait photos in small tiles; an album; the viewer's bar at 375 with a long Russian date; the panel and the sheet; the condition alone, with three others, and with nothing found. Nothing overlaps, wraps or scrolls sideways.
- [ ] **Step 6: Commit** `feat(web): favorites on the photos page, in albums and in the viewer`.

---

### Task 7: The demo archive and the limits

**Files:**
- Modify: `apps/api/src/demo-plan.ts`, `demo-archive.ts`, `CLAUDE.md` (the `db:demo` line)
- Test: `apps/api/src/demo-plan.spec.ts`

**Interfaces — Produces:** `DemoItem.favorite: boolean`, for the member named by `--email`, from a random stream of its own so that everything else stays as it was.

- [ ] **Step 1: Write the failing test** `'marks 4% as favorites, over many years'`: a share close to 0.04 of 50,000, more than 20 different years, and the other fields equal to a snapshot taken before.
- [ ] **Step 2: Run it.** Expected: FAIL. **Step 3: Implement. Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Measure** on a throwaway database with 50,000 photos, 20 requests each, median: the summary, a month's page and the neighbours with `favorite=true`, alone and with `visibility=private`; the page and the summary without a filter, against `main`. Expected: at most 300 ms, and no more than 20% slower without a filter. Over that: a partial index on `favorite (user_id, asset_id) where marked`, measured again. Drop the database.
- [ ] **Step 6: Commit** `feat(api): the demo archive has favorites`.

---

### Task 8: End to end, and the documents

**Files:**
- Create: `apps/web-e2e/tests/favorites.spec.ts`
- Modify: `docs/architecture/backend.md` (the table's columns and rules, the route, the parameter), `docs/architecture/frontend.md` (the `/favorites` row goes; the star, F, `FavoriteMarks`, the condition), `docs/design/components/PhotoTile/README.md` (the backing instead of the outline, beside the lock, when it can be pressed), `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A11d settled and deferred)

- [ ] **Step 1: Write the scenarios** on `openLongTimeline`:

```ts
test('stars two photos, filters, and Undo brings one back', ...);
// hover, tile-star ×2; filter-favorite-yes → 2 tiles, URL ?favorite=yes; star off on a tile → 1; Undo → 2; reload → 2
test('the viewer pages through favorites', ...); // three; star off in the viewer, → next favorite, close, 2 tiles
test('stars a selection, and takes it off', ...);
test('a viewer’s star is their own', ...); // a family photo, a member with the viewer role; the owner sees no star
test('on a touch screen a tap in the star’s corner opens the photo', ...); // a context with hasTouch, isMobile
test('in small tiles the ring, the lock and the star of a portrait photo do not overlap', ...); // bounding boxes
```

- [ ] **Step 2: Run `pnpm e2e`.** Expected: PASS, the old scenarios included, in en and ru.
- [ ] **Step 3: Update the documents.**
- [ ] **Step 4: Run** `pnpm test`, `pnpm typecheck`, `pnpm build`, then `pnpm lint`. Expected: all exit 0.
- [ ] **Step 5: Commit** `test(web): end-to-end scenarios for favorites` and `docs: favorites on the photos page`.
