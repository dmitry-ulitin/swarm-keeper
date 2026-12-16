# A6b Private and Family Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New uploads are private; their owner makes them family (or private again) from the end-of-upload message, the upload page, the viewer and the timeline selection, with Undo.

**Architecture:** The server already hides private assets (`visibleAssets`). We create uploads as `private`, add one batch route `POST /assets/visibility` that mirrors `POST /assets/delete`, and expose `visibility` + `canChangeVisibility` on timeline items and details. The web shows a lock on private tiles and calls the route from four places; each place updates its state locally and offers Undo.

**Tech Stack:** NestJS + Kysely (api), Angular 22 + NgRx SignalStore + Transloco (web), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-16-private-family-design.md`

## Global Constraints

- Only the asset's owner changes its visibility, whatever the role; only live (not deleted) assets.
- Batch: 1–500 ids (`parseIds`), all or nothing. Visible but not owned → `403 FORBIDDEN`; not visible / unknown / deleted → `404 NOT_FOUND` (same body shape as delete: `{ code, params: { id } }`).
- Existing assets are not migrated; the column default stays `family` (only the upload path writes `private`).
- `audit_event` action `asset.visibility`, params `{ from, to }`, one per changed asset, same transaction.
- `updated_at` is set on every changed asset (synced table).
- The response lists only assets whose visibility actually changed (`changed`); Undo sends the opposite visibility for exactly those.
- No confirmation dialog for visibility changes.
- After changing a route: `pnpm openapi && pnpm api-client:build`, commit both files.
- Web: no literal text in templates; en + ru with ICU plurals; tokens only; OnPush; features never import each other.

## Review Focus

- A batch mixing the caller's private and family assets: only the ones that differ are changed and reported; Undo must not flip the others. (Task 3 test `reports only changed ids`; Task 5 store test.)
- Another member's private asset id inside an otherwise valid batch: 404, nothing changed, and the body identical to an unknown id. (Task 3.)
- An asset deleted between selection and request: 404 and nothing changed. (Task 3.)
- An upload that ended `duplicate` or `done` with `stillProcessing` (no `assetId`): "Show to family" sends only known asset ids, and is not offered when there are none. (Task 7.)
- Sharing from the viewer opened on an asset the timeline has not loaded: the store update is a no-op, not an error. (Task 6.)

---

### Task 1: Uploads become private

**Files:**
- Modify: `apps/api/src/modules/assets/verify-upload.ts` (the `insertInto('asset')` values)
- Test: `apps/api/src/modules/assets/verify-upload.spec.ts`

- [ ] **Step 1:** In `'turns fresh bytes into a blob, an asset and an audit event'` change the expected `visibility: 'family'` to `visibility: 'private'`. Add a test `'an upload reaching an asset the owner already has keeps its visibility'`: seed the owner's live asset on the same bytes with `visibility: 'family'` (as the existing tests at lines ~133/286 set columns), upload the same bytes again, run verify, expect the upload `done` with that `assetId` and the asset still `family`.
- [ ] **Step 2:** Run `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/verify-upload.spec.ts` — the first fails (`family` ≠ `private`).
- [ ] **Step 3:** Add `visibility: 'private'` to the inserted values.
- [ ] **Step 4:** Run the file again: PASS. Run the whole API suite (`pnpm --filter @swarm-keeper/api test`): any test that uploaded through the real flow and expected another member to see the result must now share it or seed instead; fix those by seeding with `peopleKit().seed` (which keeps `family`).
- [ ] **Step 5:** Commit `feat(api): uploads are private`.

### Task 2: Items and details carry visibility

**Files:**
- Modify: `apps/api/src/modules/assets/timeline.service.ts` (`items()` selects `asset.visibility`, `asset.deletedAt` is already null there; `ItemRow`, `toItem`, `TimelineItem`)
- Modify: `apps/api/src/modules/assets/trash/trash.service.ts` (caller of `toItem`)
- Modify: `apps/api/src/modules/assets/details.service.ts`
- Modify: `apps/api/src/modules/assets/openapi.ts` (`TimelineItem`, `AssetDetails`)
- Test: `apps/api/src/modules/assets/timeline.spec.ts`, `details.spec.ts`, `trash/trash.spec.ts`

**Interfaces:**
- Produces: `TimelineItem` and `AssetDetails` gain `visibility: 'private' | 'family'` and `canChangeVisibility: boolean` (both required). `toItem(row: ItemRow, canDelete: boolean, canChangeVisibility: boolean)`; `ItemRow` gains `visibility: string`, `ownerId: string | null`.
- Rule: `canChangeVisibility = row.ownerId === ctx.userId` for live assets; always `false` for trash items.

- [ ] **Step 1:** Tests: timeline item of the caller's private asset has `{ visibility: 'private', canChangeVisibility: true }`; another member's family asset `{ visibility: 'family', canChangeVisibility: false }` (also for an admin caller); `GET /assets/:id/details` the same two cases; a trash item has `canChangeVisibility: false`. Update the existing exact `toEqual` item expectation in `timeline.spec.ts` (~line 133).
- [ ] **Step 2:** Run the three spec files: FAIL.
- [ ] **Step 3:** Implement; add both properties to the two OpenAPI schemas (`required` + `properties`, `visibility` as enum, descriptions "Who sees it" / "Whether the caller may change who sees it").
- [ ] **Step 4:** Run the files: PASS. `pnpm openapi && pnpm api-client:build`.
- [ ] **Step 5:** Commit `feat(api): timeline items and details carry visibility` (with `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`).

### Task 3: `POST /assets/visibility`

**Files:**
- Create: `apps/api/src/modules/assets/visibility.controller.ts`, `apps/api/src/modules/assets/visibility.service.ts`, `apps/api/src/modules/assets/visibility.spec.ts`
- Modify: `apps/api/src/modules/assets/assets.module.ts`, `apps/api/src/modules/assets/openapi.ts`, `apps/api/src/modules/assets/trash/ids-input.ts` (export a reusable parser), `docs/architecture/backend.md`

**Interfaces:**
- Consumes: `parseIds` (`trash/ids-input.ts`), `visibleAssets`, `recordAuditEvent`, `FamilyDb.run`, `@RequirePermission`, `@Family()`, `ref`, `ApiErrors`.
- Produces: `parseVisibilityInput(body: unknown): { ids: string[]; visibility: 'private' | 'family' }` (bad `visibility` → `400 { code: 'INVALID_REQUEST', params: { field: 'visibility' } }`); `VisibilityService.set(ctx, ids, visibility): Promise<{ changed: string[] }>`; route `POST /api/v1/assets/visibility`, `@HttpCode(200)`, `@RequirePermission('asset', 'update')`, `operationId: 'setAssetVisibility'`, body schema `VisibilityInput` `{ ids: uuid[] (1..500), visibility: enum }`, response `VisibilityResult` `{ changed: uuid[] }`, `@ApiErrors(400, 403, 404)`.

- [ ] **Step 1: Tests** in `visibility.spec.ts` (setup like `trash/trash.spec.ts`: `startArchiveApp`, `peopleKit`):
  - `'the owner shares and hides own assets, with audit'`: seed two private assets of a member; post `family` → `changed` both; another member's `/timeline` now lists them; audit rows `asset.visibility` with params `{ from: 'private', to: 'family' }` and actor the member; `updatedAt` moved. Post `private` → the other member no longer sees them.
  - `'reports only changed ids'`: one private, one family; post `family` → `changed` = the private one; only one audit row.
  - `'refuses another member's family asset, changing nothing'`: batch [own private, other's family] → 403 `FORBIDDEN` with `params.id` = the other's; own asset still private. Same for an admin caller on a member's family asset.
  - `'another member's private asset looks like a missing one'`: 404 `NOT_FOUND`; compare the body's shape to the body for a random UUID (both `{ code: 'NOT_FOUND', params: { id } }`).
  - `'refuses deleted assets'`: seeded `deleted: true` own asset → 404.
  - `'validates the input'`: missing/invalid `visibility` → 400 `field: 'visibility'`; empty ids, 501 ids → 400 `field: 'ids'`.
  - `'a viewer may not'`: viewer → 403 (permission guard).
- [ ] **Step 2:** Run the file: FAIL (404 route).
- [ ] **Step 3:** Implement. Service, in one `FamilyDb.run`: select `visibleAssets(...).where('asset.familyId','=',ctx.familyId).where('asset.id','in',ids)` with `id, ownerId, visibility`, `.forUpdate()`; for each id in order: missing → 404, `ownerId !== ctx.userId` → 403; `changed` = rows whose visibility differs; update `visibility` + `updatedAt` for `changed`; one audit per changed id. Register controller + service in `assets.module.ts`; add both schemas to `openapi.ts`.
- [ ] **Step 4:** Run the file: PASS; whole API suite: PASS. `pnpm openapi && pnpm api-client:build`.
- [ ] **Step 5:** `backend.md`: in the archive section state that uploads are created private, add the route with its rules and the `asset.visibility` audit action. Commit `feat(api): owners change who sees their assets`.

### Task 4: Lock mark on private tiles

**Files:**
- Modify: `libs/web/ui/icons.json` (add `"lock"`), then `pnpm icons:build` (regenerates `libs/web/ui/src/icons/icons.ts`)
- Modify: `libs/web/ui/src/tiles/photo-tile.ts`, `photo-tile.html`, `photo-tile.scss`
- Modify: `apps/web/src/i18n/en.json`, `ru.json` (global scope, wherever the tile's existing aria texts live — follow the tile's current keys)
- Test: `libs/web/ui/src/tiles/photo-tile.spec.ts`

**Interfaces:**
- Produces: `TileView` gains optional `visibility?: 'private' | 'family'`. A private tile renders `<span class="lock" data-test="tile-private" role="img" [attr.aria-label]="…private…"><mat-icon svgIcon="lock" aria-hidden="true" /></span>` in the top-right corner (opposite the check ring; it stays visible while selecting). Copy: en "Private", ru "Личное".

- [ ] **Step 1:** Tests: private tile shows `[data-test="tile-private"]` with the label (en and ru); family tile and a tile without `visibility` do not.
- [ ] **Step 2:** Run `pnpm --filter @swarm-keeper/web test`: FAIL.
- [ ] **Step 3:** Implement; style with tokens only (same scrim/colour treatment as `.duration`).
- [ ] **Step 4:** Run: PASS. **Step 5:** Commit `feat(web): private tiles carry a lock`.

### Task 5: Visibility from the timeline selection

**Files:**
- Modify: `libs/web/features/gallery/src/data-access/timeline-api.ts`, `timeline.store.ts`
- Modify: `libs/web/features/gallery/src/ui/selection-bar.ts`, `selection-bar.html`
- Modify: `libs/web/features/gallery/src/feature/timeline.page.ts`, `timeline.page.html`
- Modify: `apps/web/src/i18n/gallery/en.json`, `ru.json`
- Test: `timeline.store.spec.ts`, `timeline.page.spec.ts`

**Interfaces:**
- Produces: `TimelineApi.setVisibility(ids: string[], visibility: Visibility): Promise<VisibilityResult>` (`Visibility` = `'private' | 'family'`, types from `@swarm-keeper/api-client`). `TimelineStore.setVisibility(ids: readonly string[], visibility): Promise<string[]>` — chunks of `MAX_IDS`, returns all `changed`, and patches them through `TimelineStore.patchVisibility(ids: readonly string[], visibility): void` (sets `visibility` on loaded items; ids not loaded are ignored), which the viewer also uses. Computed `selectionVisibility: { canChange: boolean; anyPrivate: boolean; anyFamily: boolean }` (`canChange` = non-empty and every selected item has `canChangeVisibility`). `SelectionBar` inputs `canShare = input(false)`, `canHide = input(false)`, outputs `share`, `hide`; buttons `data-test="selection-share"` (icon `group`, "Show to family" / "Показать семье") and `selection-hide` (icon `lock`, "Make private" / "Сделать личными").
- Copy (gallery): `visibility.shared` "{count, plural, one {# item is now visible to the family} other {# items are now visible to the family}}" / ru "{count, plural, one {# объект теперь видит семья} few {# объекта теперь видит семья} many {# объектов теперь видит семья} other {# объекта теперь видит семья}}"; `visibility.hidden` "{count, plural, one {# item is now private} other {# items are now private}}" / ru "{count, plural, one {# объект теперь личный} few {# объекта теперь личные} many {# объектов теперь личные} other {# объекта теперь личные}}"; `visibility.failed` "Could not change who sees them. Try again" / "Не удалось изменить, кто их видит. Попробуйте ещё раз". Undo reuses `trash.undo`.

- [ ] **Step 1:** Store tests: `setVisibility` patches only `changed` items and returns them; ignores unknown ids; 501 ids → two requests. Selection tests: `selectionVisibility` false when one selected item has `canChangeVisibility: false`; `anyPrivate`/`anyFamily` per mix. Page tests: bar shows share only when `anyPrivate`, hide only when `anyFamily`, neither when `!canChange`; clicking share calls `store.setVisibility(selected, 'family')`, clears the selection, opens the snack "2 items are now visible to the family" with "Undo" for 8 s, and Undo calls `setVisibility(changed, 'private')`; a failure shows `visibility.failed`.
- [ ] **Step 2:** Run web tests: FAIL. **Step 3:** Implement (items carry the new fields from Task 2's regenerated client; pass `visibility` to `sk-photo-tile` via `TileView`). **Step 4:** Run: PASS (also `pnpm lint` for i18n keys). **Step 5:** Commit `feat(web): share or hide a selection`.

### Task 6: Visibility in the viewer

**Files:**
- Modify: `libs/web/features/gallery/src/data-access/viewer-api.ts`, `viewer.store.ts`
- Modify: `libs/web/features/gallery/src/feature/viewer.page.ts`, `viewer.page.html`
- Modify: `libs/web/features/gallery/src/ui/info-panel.ts`, `info-panel.html`
- Modify: `apps/web/src/i18n/gallery/en.json`, `ru.json`
- Test: `viewer.store.spec.ts`, `viewer.page.spec.ts`, `info-panel.spec.ts`

**Interfaces:**
- Consumes: `TimelineStore.patchVisibility` (Task 5) to update the timeline beneath.
- Produces: `ViewerApi.setVisibility(ids, visibility)`; `ViewerStore.setVisibility(visibility): Promise<string[]>` (sends `[id]`, updates `details.visibility` and the details cache). Toolbar button shown when `details.canChangeVisibility`: private → `data-test="viewer-share"` (icon `group`, aria "Show to family"), family → `viewer-hide` (icon `lock`, aria "Make private"). `PanelDetails` gains `visibility`; the panel row "Visible to" / "Кто видит": "Only you" / "Только вы", "The whole family" / "Вся семья" (`data-test="info-visibility"`).
- Snack and Undo as in Task 5 with `count: 1`.

- [ ] **Step 1:** Tests: button per state and hidden without `canChangeVisibility`; clicking share calls the API with `[id], 'family'`, flips the button to hide, patches the timeline beneath, shows the snack; Undo sends `'private'`; when `changed` is empty no snack. Panel row text in en and ru.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5:** Commit `feat(web): share or hide from the viewer`.

### Task 7: "Show to family" after an upload

**Files:**
- Modify: `libs/web/features/upload/src/data-access/upload-api.ts` (`UploadApi` port + `HttpUploadApi`), `upload-queue.ts`
- Modify: `libs/web/features/upload/src/feature/upload-indicator.ts`, `upload.page.ts`, `upload.page.html`, `testing.ts`
- Modify: `apps/web/src/i18n/en.json`, `ru.json` (shell keys), `apps/web/src/i18n/upload/en.json`, `ru.json`
- Test: `upload-queue.spec.ts`, `upload-indicator.spec.ts`, `upload.page.spec.ts`

**Interfaces:**
- Produces: `UploadItemState.assetId: string | null` (set from `UploadStatus.assetId` when verify ends `done`; null otherwise). `UploadRunResult.assetIds: string[]` (`done` items of the run with an `assetId`). `UploadQueue.shareLastRun(): Promise<string[]>` — sends `lastRun().assetIds` as `family` in chunks of 500, returns `changed`, and remembers them so `UploadRunResult.shared` becomes `true` (the button then hides). `UploadQueue.unshare(ids: string[]): Promise<void>` sends `private` (for Undo) and resets `shared`. `UploadApi.setVisibility(ids, visibility): Promise<{ changed: string[] }>`.
- End-of-run snack (indicator): when the run did not fail and `assetIds.length > 0`, the action is "Show to family" / "Показать семье" (`shell.uploadShare`) instead of "Show"; it calls `shareLastRun()` then opens "N items are now visible to the family · Undo" (`shell.shared`, plurals as in Task 5), Undo → `unshare`. A failed run keeps "Details"; a run with no new assets keeps "Show".
- Upload page finished summary: a button `data-test="upload-share"` (icon `group`, `upload.share` "Show to family" / "Показать семье") while `lastRun` has `assetIds` and is not `shared`; same snack and Undo.

- [ ] **Step 1:** Tests: queue — `done` items keep `assetId`, `duplicate` and `stillProcessing` items have none, `lastRun().assetIds` lists only those; `shareLastRun` posts them in chunks and sets `shared`; `unshare` posts `private`. Indicator — action text per case (share / details / show), clicking share calls `shareLastRun` and shows the result snack. Page — button visible only with ids and not shared, en + ru texts, hidden after sharing.
- [ ] **Step 2–4:** FAIL → implement → PASS (`pnpm lint` for keys). **Step 5:** Commit `feat(web): show a finished upload to the family`.

### Task 8: End to end, docs

**Files:**
- Create: `apps/web-e2e/tests/visibility.spec.ts`
- Modify: `apps/web-e2e/tests/trash.spec.ts` (`photoByAnother`: after `upload`, click `upload-share`, wait for the share snack)
- Modify: `docs/architecture/frontend.md`, `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A6b settled line, like A6a's)

- [ ] **Step 1:** `visibility.spec.ts` (en + ru projects, helpers copied from `trash.spec.ts`): member A uploads a photo; its tile has `tile-private`; member B (own context, same family — create both with `createMember`) does not see it; A clicks `upload-share` on `/upload`; B reloads and sees it; A opens it in the viewer, clicks `viewer-hide`, then Undo in the snack; B still sees it; A clicks `viewer-hide` again and B no longer sees it.
- [ ] **Step 2:** `pnpm e2e` (with `pnpm infra:up`): all scenarios PASS, including the updated trash viewer scenario.
- [ ] **Step 3:** `frontend.md`: the lock mark, viewer button and panel row, selection buttons, end-of-upload action, Undo. Roadmap: A6b settled summary with the design path.
- [ ] **Step 4:** `pnpm lint && pnpm typecheck && pnpm test` PASS. **Step 5:** Commit `test(e2e): private and family`, `docs: private and family in the architecture docs and roadmap`.
