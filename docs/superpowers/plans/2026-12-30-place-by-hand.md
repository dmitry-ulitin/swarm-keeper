# Place by Hand Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One photo or a selection gets a place, by a town's name or a point on the map, and is then on the map, in the search, the filters and the export like any other.

**Architecture:** A new table `asset_place` holds places given by hand, one row per asset; `photo_meta` stays what the file says. A row there wins over `photo_meta` in every read, through helpers in one file. The web gets one dialog, opened by one service from the viewer and from selections, with the map component of A11h.

**Tech Stack:** NestJS, Kysely, PostgreSQL 18; Angular 22 signals, Material, MapLibre; Vitest, Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-30-place-by-hand-design.md`

## Global Constraints

- API changes are additive. After a route changes: `pnpm openapi && pnpm api-client:build`, both files committed. After the migration: `pnpm db:types`.
- An archive table has `family_id` and `select enable_family_rls('<table>')`; migrations import nothing from `src`.
- Rights: `describeRights` and `mayDescribe`. A selection changes whole or not at all; at most 500 ids a request.
- Coordinates go into no log and no audit event. The event is `asset.update` with `params: { fields: ['place'] }`, in the same transaction; `asset.updated_at` moves too.
- Everything shown comes from `visibleAssets`. Everything runs in `FamilyDb.run`.
- A place is refused when out of range or exactly 0, 0: `400 INVALID_REQUEST { field: 'place' }`.
- Suggestions: same calendar day (`taken_at_local`), at most 3 different places, the nearest in time first.
- Texts, en / ru: Set place / Указать место; Change / Изменить; Place / Место; Remove the given place / Убрать указанное место; Given by hand / Указано вручную.
- Tokens only, both sizes, no `::ng-deep`, `!important`, `.mat-mdc-*`. No literal text in templates. The page asks no outside server for anything.
- Run e2e with `env -u PORT -u HOST`. Commits: Conventional Commits with the session's attribution lines.

`api/` is `apps/api/src/modules/`, `gallery/` is `libs/web/features/gallery/src/`.

## Review Focus

- A photo whose file has coordinates and which got another place by hand must be nowhere at its old spot: not in the old circle, not under the old `place`, not found by the old town. → Task 2.
- A photo given a point in the middle of the sea has a place without names; it must not fall back to the names of its file. → Task 2.
- A selection over 500 photos where a later request fails: the message and Undo are about what was changed. → Task 4.
- The dialog over the map page: two maps are on the page at once. → Task 5.
- Somebody types a town and presses Enter or Save before the answer has come: nothing wrong is saved. → Task 5.

---

### Task 1: The table, and towns by size

**Files:**
- Create: `apps/api/migrations/<timestamp>_asset_place.ts` (`pnpm db:new asset_place`)
- Modify: `api/places/geonames.ts`, `apps/api/src/database/schema.ts` (generated)
- Test: `api/places/geonames.spec.ts`, `api/assets/archive-tables.spec.ts` (if it lists tables)

**Interfaces:**
- Produces: table `asset_place`: `asset_id uuid` primary key → `asset` on delete cascade; `family_id uuid not null` → `organization`; `latitude`, `longitude` `double precision not null`; `x24`, `y24` generated as in `1798493232184_places.ts`; `town_id`, `region_id`, `country_id` `integer`; `places_version text`; `updated_at timestamptz not null default now()`; a check that the coordinates are a place; index `(family_id, x24, y24)`; family RLS.
- Produces: `place.population integer not null default 0`; `PlaceRow.population: number`.

- [ ] **Step 1: Write the failing test** `towns come with their population` (field 14 of `cities500`, counted from 0; 0 for regions and countries), read from the fixture and after `loadPlaces`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api test geonames`. Expected: FAIL.
- [ ] **Step 3: Write the migration** with `down`, run `pnpm db:migrate && pnpm db:types`, and load the population in `readGeoNames` and `loadPlaces`.
- [ ] **Step 4: Run** the spec, `pnpm db:migrate:down && pnpm db:migrate`, and `pnpm --filter @swarm-keeper/api test archive-tables`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): a table for places given by hand`.

### Task 2: One place for every read

**Files:**
- Create: `api/assets/asset-place.ts`
- Modify: `api/assets/{timeline-filter,photo-search,place-cells,details.service,openapi,index}.ts`, `api/places/{map.service,name-places,places-safety-net,testing}.ts`, `api/exports/sidecar.ts`
- Test: `api/places/hand-place.spec.ts` (new), `api/places/name-places.spec.ts`, the exports spec that covers sidecars

**Interfaces:**
- Produces in `asset-place.ts`:

```ts
type PlaceColumn = 'latitude' | 'longitude' | 'x24' | 'y24' | 'townId' | 'regionId' | 'countryId';
/** The column of the place that counts, for a query with `asset_place` and `photo_meta` left-joined. */
export const placed: <T>(column: PlaceColumn) => RawBuilder<T | null>;
/** Ids of the family's assets in these cells, or, for null, with any place: by hand, else by file. */
export const assetsIn: (ctx: FamilyContext, cells: Cells | null) => RawBuilder<unknown>;
```
- Produces: `inCells(cells, table: 'photo_meta' | 'asset_place')`; `AssetDetails.place.byHand: boolean`; `Sidecar.location.byHand: boolean`; in `testing.ts` `givePlace(who, assetId, spot)`.

`placed` chooses by whether the row of `asset_place` is there, with `case`, not `coalesce`: a point without names must not take the file's. `takenIn` becomes `asset.id in (assetsIn)`, a union like `hasAllWords`, so that both indexes on cells are used.

- [ ] **Step 1: Write the failing tests** in `hand-place.spec.ts`, with a photo of Varenna given Moscow, one without a place given Como, and one left alone:
  - `the summary, the circles, the panel and the timeline agree`: the same ids and numbers for each circle's `place`; nothing at Varenna.
  - `no place: only what has none by file and none by hand`.
  - `the search finds it by the new town and not by the old one`.
  - `details name the new place and say byHand`; the photo left alone says `byHand: false`.
  - `a point at sea has a place and no names` (file: Varenna).
  - `another record of the same file keeps the file's place`.
  - `the export has the new place, altitude null, byHand true`.
- [ ] **Step 2: Write the failing test** in `name-places.spec.ts`: `another list names places given by hand again`, also when nothing in `photo_meta` waits, and the safety net asks for them.
- [ ] **Step 3: Run** the three specs. Expected: FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `pnpm --filter @swarm-keeper/api test`. Expected: PASS, the A11h specs unchanged. Then `pnpm openapi && pnpm api-client:build`.
- [ ] **Step 6: Commit** `feat(api): a place given by hand counts everywhere`.

### Task 3: Giving a place

**Files:**
- Create: `api/places/{place-input,photo-place.service,photo-place.controller,towns}.ts`
- Modify: `api/places/{places.module,map.controller,openapi}.ts`
- Test: `api/places/{photo-place,towns}.spec.ts`

**Interfaces:**
- Consumes: `asset_place`, `placed`, `TownIndex`, `mayDescribe`.
- Produces, all behind `asset:read`:

```ts
interface Names { town: PlaceName | null; region: PlaceName | null; country: PlaceName | null }
interface Spot { latitude: number; longitude: number }
// GET /map/towns?q=            operationId findTowns
{ towns: (Names & Spot & { id: number })[] }              // at most 10
// GET /map/name?latitude=&longitude=   operationId namePoint
Names
// POST /assets/place/summary   { ids }                   operationId getAssetsPlaceSummary
{ placed: number; byHand: number; suggestions: (Names & Spot & { minutes: number })[] }
// POST /assets/place           operationId changeAssetsPlace
{ changes: { ids: string[]; place: Spot | null }[]; onlyMissing?: boolean }
// → what the changed photos had by hand; null: nothing. The same shape goes back as Undo.
{ changed: { ids: string[]; place: Spot | null }[] }
```
- Produces: `nameSpots(trx, spots: Spot[]): Promise<{ version: string | null; names: Named[] }>` in `towns.ts`: a `TownIndex` of the towns within one degree of latitude of each spot, so the rule is the worker's own.

- [ ] **Step 1: Write the failing tests** of towns: `Неаполь: the Italian one first` (add the five to the fixture, with their real populations); `an exact name comes before a larger town that begins so`; en, ru and the local name; several words must all be in the name; blank or over 100 characters is 400; no list loaded gives none; `a point is named as the worker names it` for Varenna, a point at sea and one beside the 180th meridian.
- [ ] **Step 2: Write the failing tests** of changing: names are there at once; `onlyMissing` leaves alone what has a place by file or by hand; null takes back and the file's place returns; `changed` sent back restores everything, over several `changes` with different places; an unchanged photo is not in `changed`, and has no audit event; the event has no coordinates; 404 for an unseen id, 403 for a viewer and for somebody else's family photo without `create`, and then nothing is changed; an id twice, over 500 ids in all, `0, 0`, `91`, `NaN` are 400; another family's photo is 404.
- [ ] **Step 3: Write the failing tests** of the summary: counts; suggestions from the same day only, nearest first, one per town, at most 3; from a place given by hand; from the placed photos of the selection itself for the others in it; never from somebody else's private photo; none for photos without a date; unseen ids are left out.
- [ ] **Step 4: Run.** Expected: FAIL.
- [ ] **Step 5: Implement.** Rows are locked in the order of ids, as `TagsService.lock` does. The nearest in time is between a photo that needs a place (all, when none does) and any other placed one.
- [ ] **Step 6: Run** `pnpm --filter @swarm-keeper/api test`, `pnpm openapi && pnpm api-client:build`, `pnpm typecheck`. Expected: PASS.
- [ ] **Step 7: Measure** on a throwaway database with `db:demo --count 50000`, 5,000 of them given places by SQL: summary, circles at zooms 2, 8 and 14, timeline under `place` and `place=none`, search by a town, towns. Expected: medians within 300 ms, towns within 100 ms. Drop that database afterwards.
- [ ] **Step 8: Commit** `feat(api): give photos a place`.

### Task 4: Changes of places in the web app

**Files:**
- Create: `gallery/data-access/{places-api,place-edits}.ts`
- Modify: `gallery/data-access/{timeline.store,viewer.store,map.store,album.store,index,testing}.ts`
- Test: `gallery/data-access/place-edits.spec.ts`, the four stores' specs

**Interfaces:**
- Produces: `PlacesApi` with `towns(q)`, `name(spot)`, `summary(ids)`, `change(changes, onlyMissing)`.
- Produces: `PlaceEdits`, in the manner of `TagEdits` (one request at a time, 500 ids each, a photo that is gone is skipped):

```ts
export interface PlacesChanged { changed: { ids: string[]; place: Spot | null }[]; gone: readonly string[] }
listen(listener: (change: PlacesChanged) => void): void;
change(ids: readonly string[], place: Spot | null, onlyMissing: boolean): Promise<{ changes: PlacesChanged[]; left: string[]; failed: boolean }>;
undo(changes: readonly PlacesChanged[]): Promise<boolean>;
```

- [ ] **Step 1: Write the failing tests** of `PlaceEdits`: 1,200 ids go in three requests in order; the second one fails: `changes` has the first 500, `left` the rest; a gone photo is skipped and told; Undo sends every `changed` back with `onlyMissing` false.
- [ ] **Step 2: Write the failing tests** of the stores: the timeline is read again under a search or a `place`, and not otherwise; the map always; the viewer reads the details of its photo again when it is among the changed, keeping the photo and the zoom; all of them drop what is gone.
- [ ] **Step 3: Run.** Expected: FAIL. **Implement. Run.** Expected: PASS.
- [ ] **Step 4: Commit** `feat(web): changes of places`.

### Task 5: The dialog

**Files:**
- Create: `gallery/feature/place.dialog.{ts,html,scss}`, `gallery/feature/photo-placing.ts`
- Modify: `gallery/ui/{map-engine,map-canvas}.ts`, `gallery/ui/map-canvas.{html,scss}`, `gallery/feature/map.page.html`, `apps/web/src/i18n/gallery/{en,ru}.json`
- Test: `gallery/feature/{place.dialog,photo-placing,map-canvas}.spec.ts`

**Interfaces:**
- Consumes: `PlacesApi`, `PlaceEdits`.
- Produces: `MapEvents.pressed(at: Spot)`; `MapCanvas` gets `point = input<Spot | null>(null)` (a marker, not a button), `label = input<string>()`, an id of its own per instance, and `pressed = output<Spot>()`.
- Produces: `PhotoPlacing` (root) with `open(ids: readonly string[], now?: Spot | null): Promise<string[]>`: the ids that are done with, `[]` when cancelled, as `PhotoTagging.selection`.
- The dialog closes with `{ place: Spot | null; onlyMissing: boolean } | undefined`.

- [ ] **Step 1: Write the failing tests** of the map: two on one page have different ids and labels; a press gives degrees within ±180; the point is pinned, moves and goes; a press on the map page still closes its panel.
- [ ] **Step 2: Write the failing tests** of the dialog:
  - `Save is off until there is a point`; a suggestion, a town and a press each set it, the last one wins.
  - `a town is asked for 200 ms after typing, and an answer to older words is dropped`; `typed words without a chosen town save nothing`.
  - the name under the map: the town's at once, a point's from the server, coordinates when it has none; a late name of an earlier point is dropped.
  - `some have a place: leave is chosen, replace changes all`; when all have one there is no choice and `onlyMissing` is false.
  - `Remove the given place` only with `byHand > 0`, and closes with `place: null`.
  - no map file: its box says so and a town can be saved; the suggestions could not be read: the rest works.
- [ ] **Step 3: Write the failing tests** of `PhotoPlacing`: pressed twice opens one dialog; the message with the number and Undo; nothing changed; a failure half way; Undo that fails.
- [ ] **Step 4: Run.** Expected: FAIL. **Implement**, with Material's autocomplete for the town. **Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): a dialog for the place of photos`.

### Task 6: Where it is opened

**Files:**
- Modify: `gallery/ui/{info-panel,selection-bar}.{ts,html}`, `gallery/ui/info-panel.scss`, `gallery/feature/{viewer,timeline,album}.page.{ts,html}`, `apps/web/src/i18n/gallery/{en,ru}.json`
- Test: `gallery/feature/{info-panel,selection-bar,viewer.page,timeline.page,album.page}.spec.ts`

**Interfaces:**
- Produces: `InfoPanel`: `place` gets `byHand: boolean`, new `canPlace = input(false)`, `placing = output<void>()`; `SelectionBar`: `canPlace = input(false)`, `place = output<void>()`, hook `selection-place`.

- [ ] **Step 1: Write the failing tests:** the row without a place is there only for those who may describe; Change, Set place, "Given by hand"; the viewer's keys rest while the dialog is open; after saving, Information has the new place and the photo stays; under `place=none` the viewer behaves as after losing a filtered tag; Place in More where Tags is, for the same people; the selection ends as after tagging.
- [ ] **Step 2: Run.** Expected: FAIL. **Implement. Run** all gallery specs. Expected: PASS.
- [ ] **Step 3: Commit** `feat(web): give photos a place from Information and a selection`.

### Task 7: In a real browser, and the documents

**Files:**
- Create: `apps/web-e2e/tests/place-by-hand.spec.ts`
- Modify: the documents the spec names

- [ ] **Step 1: Write the scenarios**, en and ru, in an archive of their own as `map.spec.ts` does: a photo without a place gets Moscow by name in the viewer, is found by the name and is in a circle on the map; a selection of two gets a point by a press on the map, Undo takes it back; removing the given place; no request to an outside server.
- [ ] **Step 2: Run** `env -u PORT -u HOST pnpm e2e place-by-hand map`. Expected: PASS.
- [ ] **Step 3: Look at it** (CLAUDE.md, UI verification) at 1440 and 375 px in the states the spec lists; fix and repeat until clean.
- [ ] **Step 4: Update the documents.** `backend.md`: the table, the routes, "a place by hand wins". The roadmap: A11i settled, with links.
- [ ] **Step 5: Run** `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` and the whole `pnpm e2e`. Expected: PASS.
- [ ] **Step 6: Commit** `test(e2e): a place by hand` and `docs: a place by hand`.

For the owner after the merge: `pnpm db:migrate`, then `pnpm places:load`.
