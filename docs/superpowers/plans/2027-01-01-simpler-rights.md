# Simpler Rights (A17) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A family album holds only what the family sees, and what is one's own can be hidden, described and deleted whatever one's role.

**Architecture:** The server keeps the first rule: one function takes photos out of family albums wherever they become private, and adding private photos to a family album is refused until the request says that the person agreed. A new read tells which family albums hold the chosen photos, so the web asks one question before anything changes. The second rule is two more permissions for `viewer`.

**Tech Stack:** NestJS, Kysely, PostgreSQL 18 (RLS), Angular 22, Vitest, Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2027-01-01-simpler-rights-design.md`

## Global Constraints

- Branch `feat/simpler-rights`. English in code, comments, docs and commits. Conventional Commits with the session's attribution lines.
- Invariant: no row of `album_asset` joins an album with `visibility = 'family'` to an asset with `visibility = 'private'`, whatever the asset's kind and whether it is in the trash.
- Each membership removed leaves an `album_asset` tombstone; a removed cover becomes null; `album.updated_at` moves; one `album.remove { assetIds }` audit event per album; all in the same transaction.
- Making an album private still closes its link, and `ALBUM_HAS_OTHERS_PHOTOS` still refuses. `guestAssets` does not change.
- A refusal changes nothing. Errors are `{ code, params }`.
- API changes are additive. After a route or schema change: `pnpm openapi && pnpm api-client:build`, both files committed. After a migration: `pnpm db:types`.
- Web: no literal text in templates, en and ru keys together, tokens only, standalone + OnPush + signals, features never import each other.
- Never run the API's tests beside the worker's: they share `swarm_keeper_test`.

## Review Focus

1. **Somebody hides a photo while another member adds it to a family album, or its private album is made the family's**: no mix, whichever comes first (Tasks 2, 3).
2. **A private album holds a relative's photo that the relative has hidden since, or a private photo in the trash, and the album becomes the family's**: those rows go; the relative's photo is not counted, named or shown (Task 3).
3. **More than 500 photos are hidden at once**: one question with all the albums, before the first request that changes anything (Task 4).
4. **The photo open in the viewer, or the tile pressed, belongs to the very album on the screen**: it leaves the page, the viewer goes on to the next one, and Undo brings it back (Task 4).
5. **A viewer hides their photo that is in a family album**: they cannot put it back, so no Undo is offered (Task 4).

---

### Task 1: What is yours is yours, whatever your role

**Files:**
- Modify: `libs/shared/permissions/src/permissions.ts`, `apps/api/src/modules/albums/album-rights.ts`, `docs/architecture/authentication.md` (matrix, the role's code sample, the album rules)
- Test: `libs/shared/permissions/src/permissions.spec.ts`; `apps/api/src/modules/{assets/visibility,assets/description,assets/edits,assets/trash/trash,albums/albums,albums/album-assets,links/links,documents/documents,identity/member-can,identity/me.controller}.spec.ts` where they assert a viewer's refusal

**Interfaces — produces:**
```ts
viewer: ac.newRole({ asset: ['read', 'update', 'delete'], album: ['read', 'update', 'delete'], face: ['name'] })
/** Open and replace the link: whoever may rename the album and may bring in new things. */
export function mayOpenLink(r: AlbumRights, ctx: FamilyContext, album: AlbumOwnership): boolean; // mayEdit && r.create
```

- [ ] **Step 1: Write the failing tests.** In the matrix the row "edit and delete own items" becomes `everyone`. In the API, a member with a private and a family photo, a document and a family album of their own is made a viewer (`asViewer` of `links.spec.ts`), then:
  - 200 for hiding, showing, describing, tagging, turning, deleting and restoring own photos; renaming, hiding, showing and deleting the own album; taking a photo out of it; closing its link;
  - 403 for uploading (`POST /uploads`), `POST /albums`, `POST /albums/:id/assets` also to the own album, opening and replacing a link;
  - 403 for describing, deleting and hiding another member's family photo and for renaming their album;
  - the album answers `canEdit`, `canDelete`, `canChangeVisibility` true, `canAdd`, `canOpenLink` false.
- [ ] **Step 2: Run them, see them fail.** `pnpm --filter @swarm-keeper/permissions test`; `pnpm --filter @swarm-keeper/api exec vitest run src/modules/albums src/modules/links src/modules/assets/visibility.spec.ts`
- [ ] **Step 3: Implement.** Then read every `@RequirePermission('asset' | 'album', 'update' | 'delete')` route and confirm that its service checks the owner; a route that relied on the decorator alone gets that check and a test.
- [ ] **Step 4: Run the whole API suite.** Expected: PASS. An old test that says a viewer may not do this with their *own* things is changed; one about others' things is not.
- [ ] **Step 5: Commit** `feat(api): let a viewer hide, describe and delete what is their own`

### Task 2: A photo made private leaves the family albums

**Files:**
- Create: `apps/api/src/modules/assets/family-albums.ts`, `family-albums.spec.ts`
- Modify: `assets/visibility.service.ts`, `visibility.controller.ts`, `openapi.ts`, `index.ts`; `documents/document-pages.service.ts` (`shownTo`); `albums/shown.service.ts` (`hide`); generated `openapi.json`, `schema.ts`

**Interfaces — produces:**
```ts
export interface HoldingAlbum { id: string; title: string; assetIds: string[] }
/** The family albums that hold these live photos and videos of the caller's own, by title. */
export function familyAlbumsOf(trx: Transaction<DB>, ctx: FamilyContext, ids: readonly string[]): Promise<HoldingAlbum[]>;
/** Takes assets that have just become private out of every family album. The caller has locked them. */
export function leaveFamilyAlbums(trx: Transaction<DB>, ctx: FamilyContext, ids: readonly string[]): Promise<void>;
/** `leaveAlbums`: the person has agreed that they leave the family albums. */
export function setVisibilityIn(trx, ctx, ids, visibility, jobs, leaveAlbums?: boolean): Promise<string[]>;
```
- `POST /assets/visibility` takes an optional `leaveAlbums: boolean`. Without it, making private a photo or video that is in a family album answers `409 { code: 'IN_FAMILY_ALBUMS', params: {} }` and changes nothing.
- `POST /assets/family-albums { ids }` (1 to 500, `operationId: getFamilyAlbumsOfAssets`, `asset:read`) answers `{ albums: HoldingAlbum[] }`. An id the caller does not own is left out, not an error.

- [ ] **Step 1: Write the failing tests.**
  - Refused without `leaveAlbums`, nothing changed, also when only one of several ids is in an album. With it: gone from two family albums, one of them another member's; still in the caller's private album; tombstones, cover null, one audit event per album.
  - Nothing in albums: no flag needed. Making `family` ignores the flag.
  - A document that was a photo in an album goes private without the flag, and its row goes.
  - A family photo in an album joined into a private document, and a family document with such a page made private: no row is left in a family album.
  - `POST /family/shown/hide`: the albums that become private keep their photos; a photo in a family album that stays (others added to it) leaves it; the same for one in the trash.
  - Two connections: hiding a photo while another member adds it ends without a mix in both orders (two transactions as in `guest.spec.ts`, the test at its line 399).
  - `family-albums` names family albums only, never a private album or another member's photo.
- [ ] **Step 2: Run them, see them fail.** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/assets/family-albums.spec.ts src/modules/albums/shown.spec.ts src/modules/documents`
- [ ] **Step 3: Implement.** `write()` in `visibility.service.ts` calls `leaveFamilyAlbums` for `private`, pages included; `shownTo` does for what became private. `hide` makes the albums private before the photos and passes `leaveAlbums: true`. Lock assets first, then read the albums' visibility in a statement of its own.
- [ ] **Step 4: Run `pnpm openapi && pnpm api-client:build`, then the tests.** Expected: PASS
- [ ] **Step 5: Commit** `feat(api): take a photo made private out of the family albums`

### Task 3: Nothing private comes into a family album

**Files:**
- Create: migration via `pnpm db:new private_out_of_family_albums`
- Modify: `albums/album-assets.service.ts` (`add`), `albums/albums.service.ts` (`update`), `albums/openapi.ts`, both controllers' `@ApiErrors` (409)
- Test: `albums/albums.spec.ts`, `albums/album-assets.spec.ts`, `database/migrations.spec.ts`; specs of `links` and `exports` whose family album holds a private photo through the API

**Interfaces:**
- Consumes: `leaveFamilyAlbums`, `setVisibilityIn` (Task 2).
- Produces: adding to a family album, and `PATCH` to `family`, without `share: true` while own private photos are concerned answer `409 { code: 'PRIVATE_PHOTOS', params: { count } }` and change nothing. `count` is of the caller's own live photos and videos. `ownPrivateCount` stays, and is 0 for a family album.

- [ ] **Step 1: Write the failing tests.**
  - `add` and `PATCH`, each without and with `share`; adding to a private album asks nothing.
  - A private album made the family's that also holds a relative's photo hidden since, an own private photo in the trash, and an own private document: the rows go with tombstones, `count` leaves them out, and nothing tells of the relative's photo.
  - Two connections: the photo is hidden while its album becomes the family's, and while it is being added, in both orders. No mix.
  - The migration: a mixed family album loses its private rows, with tombstones and the cover; a private album loses nothing; it works for a schema owner that is no superuser (`no force row level security` around it, as in `1798298885684_birthday_to_cards.ts`).
- [ ] **Step 2: Run them, see them fail.** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/albums src/database`
- [ ] **Step 3: Implement.** `add` and `update` lock the album, then *all* assets concerned, whatever their visibility, `for update` in id order, and read the visibility from the locked rows; a private one may be seen as the family's otherwise. Both run in `unlessDeadlocked`, since hiding locks in the other order. `down` of the migration does nothing.
- [ ] **Step 4: Run `pnpm db:migrate && pnpm db:types && pnpm openapi && pnpm api-client:build`, then the whole API suite, then the worker's.** Expected: PASS. Old tests that made a mix through the API now expect the refusal; those about `guestAssets` may still make one by SQL.
- [ ] **Step 5: Commit** `feat(api): keep private photos out of the family albums`

### Task 4: One question on the screen

**Files:**
- Create: `libs/web/features/gallery/src/feature/hide-photos.ts`, `hide-photos.spec.ts`; `ui/leave-albums.dialog.{ts,html,scss}` and spec
- Modify: `ui/share-private.dialog.*` (two answers), `feature/add-to-album.ts`, `feature/{timeline,album,viewer}.page.ts`, `data-access/{timeline-api,viewer-api,albums-api}.ts`, the three stores' `setVisibility`, `ui/share-album.dialog.html` (the line `hiddenOwn` goes), `libs/web/features/upload/src/data-access/upload-{api,queue}.ts`, `apps/web/src/i18n/gallery/{en,ru}.json`

**Interfaces — produces:**
```ts
export type SharePrivateResult = 'share' | undefined;
@Injectable({ providedIn: 'root' })
export class HidePhotos {
  /** Asks if any of `ids` is in a family album. Null: cancelled. Else the albums they will leave. */
  ask(ids: readonly string[]): Promise<HoldingAlbum[] | null>;
  /** Puts what was `changed` back into the albums it left; the photos are the family's again by then. */
  putBack(albums: readonly HoldingAlbum[], changed: readonly string[]): Promise<void>;
}
```
Texts (ru; en to match):
- `share.text`: «{count, plural, one {Семья увидит # фото.} other {Семья увидит # фото.}}», title «Показать семье?», buttons «Добавить» (add) / «Показать семье» (album) and «Отмена».
- After a family album with photos was made private: «Альбом теперь личный. Фото из него семья по-прежнему видит.»; if its link was closed by that, «Ссылка для друзей закрыта.» follows. Not in a personal archive.
- `leave.title` «Сделать личным?»; `leave.one` «Фото исчезнет из альбома «{title}».»; `leave.many` «Фото исчезнут из альбомов: {titles}.» with up to three titles and «и ещё {count}»; buttons «Сделать личным» / «Отмена», the focus on «Отмена».

- [ ] **Step 1: Write the failing tests.**
  - `HidePhotos`: no album, no dialog; 501 ids make two reads and one dialog, with the albums of both joined; Cancel changes nothing; `putBack` adds each album only what had `changed`, in parts of 500.
  - Each of the three pages and the lock on a tile: the question comes before `/assets/visibility`; then `leaveAlbums: true` is sent; Undo shows the photos and puts them back.
  - On a family album's page hidden photos leave it, and come back with Undo; on a private album's page they stay. In that album's viewer the next photo is shown.
  - Without `album:create` and with albums left, the message has no Undo.
  - Adding: the question has two answers; it comes before a new album is created, so Cancel leaves no empty one. In a personal archive nothing is asked and `share: true` is sent for a family album.
  - The Undo of showing (gallery and upload) sends `leaveAlbums: true` without a question.
- [ ] **Step 2: Run them, see them fail.** `pnpm --filter @swarm-keeper/web test`
- [ ] **Step 3: Implement.** A `409 IN_FAMILY_ALBUMS` that comes all the same (added meanwhile) shows today's `gallery.visibility.failed`.
- [ ] **Step 4: Run the web suite, `pnpm lint`, `pnpm typecheck`.** Expected: PASS
- [ ] **Step 5: Look at it** as CLAUDE.md's "UI verification" says: both dialogs in ru and en at 1440 and 375, with one long title and with five albums; a viewer's menu with Trash and an empty Trash.
- [ ] **Step 6: Commit** `feat(web): ask once before photos leave or enter what the family sees`

### Task 5: Scenarios and documents

**Files:**
- Modify: `apps/web-e2e/tests/{albums,album-links,downloads,visibility}.spec.ts`; `CLAUDE.md` (Tenancy and access), `docs/architecture/{backend,frontend,authentication}.md`, `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A17), the spec where the build differs

- [ ] **Step 1: Scenarios, en and ru.**
  - `albums`: add private photos to a family album (one question), hide one from the album's page (the question names the album), a second member no longer sees it, Undo, they see it again.
  - `visibility`: a member with a family photo is made a viewer, hides it and deletes another one; the trash has it.
  - `album-links` and `downloads` used `share-keep`: the private photo is now not added to the album, and what friends see and download stays two photos.
- [ ] **Step 2: Documents.** The invariant goes into `CLAUDE.md` in one line: "A family album holds only assets the family sees: whatever makes an asset private takes it out of them (`leaveFamilyAlbums`)."
- [ ] **Step 3: Run everything.** Together: `pnpm lint`, `pnpm typecheck`, the web suite. Then the API's and after it the worker's. Then `pnpm build`, and `pnpm e2e` by itself. Expected: all exit 0
- [ ] **Step 4: Commit** `test(web): scenarios of simpler rights` and `docs: simpler rights (A17)`
