# Personal Archive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** While a family has one member the web app looks like one person's archive; when a second joins, everything about private and family comes back and the person who was alone is told once.

**Architecture:** The look follows `memberCount` of the active family through one signal, `AuthService.personal`; pages read it and pass it to `ui` components as inputs or dialog data. The server gains a mark on the sole member (`member.alone_until`), the newcomers' names in `GET /me`, and three routes under `/family`. Rights and visibility rules do not change.

**Tech Stack:** NestJS, Kysely, PostgreSQL, Better Auth 1.7.27; Angular 22 (signals, zoneless), Angular Material, Transloco; Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-25-personal-archive-design.md`

## Global Constraints

- The look is personal when the active family has exactly one member. A pending invitation does not end it.
- Changes to `/api/v1` are additive. After changing a route: `pnpm openapi && pnpm api-client:build`, commit both files. After the migration: `pnpm db:types`, commit `schema.ts`.
- Errors are `{ code, params }`. State changes write an `audit_event` in the same transaction.
- What is hidden is not in the DOM.
- No literal text in templates; every key in `en.json` and `ru.json`. Styling uses tokens only: no raw colors or px, no `::ng-deep`, `!important` or `.mat-mdc-*`.
- `layer:ui` cannot import `web-core`: it gets the look as an input or dialog data, default "together", so other callers keep today's behavior.
- Existing specs keep passing unchanged unless this plan names them (their families have `memberCount: 4`).
- Never two API test runs at once; e2e and API builds do not run together; nothing in `libs/web` or `apps/web` is edited while e2e runs.
- UI is verified in the browser at 1440 and 375 before the work is called done.

## Review Focus

1. **The look changes under an open page** (a relative joins, the tab comes back): the scroll place, a selection and an open photo stay; the timeline is not read again unless "Whose" was on. → Task 4.
2. **An owner alone with a password and no 2FA:** the server refuses `archive:export` and invitations. Downloading must still work, and the Family tab must show the way to 2FA. → Tasks 5 and 6.
3. **Reading `/me` again fails** (offline when the tab returns): the page and the look stay, nobody is signed out. → Task 3.
4. **Somebody joins while "Make private" is being pressed:** either everything becomes private before they are in, or nothing changes and the dialog says why. → Tasks 2 and 6.
5. **The family changes in another tab while the newcomer dialog is open:** OK must not mark another family's news as read. → Task 7.

## Files

| File | Responsibility |
| --- | --- |
| `apps/api/migrations/<ts>_newcomers.ts` | `member.alone_until` |
| `apps/api/src/modules/identity/newcomers.ts` | Mark on joining, names, clearing |
| `apps/api/src/modules/albums/shown.{service,controller}.ts` | What the family sees: count, make own private (this module already reaches assets and albums) |
| `libs/web/core/src/auth/auth.service.ts` | `personal`, `newcomers`, re-reading `/me`, clearing |
| `apps/web/src/app/shell/newcomers.dialog.ts`, `newcomers.ts` | The dialog, and when it opens |
| `libs/web/features/family/src/feature/shown-note.ts` | The note in the invitation dialog |

---

### Task 1: The server knows who was alone and who joined

**Files:**
- Create: the migration (`pnpm db:new newcomers`), `apps/api/src/modules/identity/newcomers.ts`, `newcomers.spec.ts`
- Modify: `create-auth.ts`, `invite-only.ts`, `me.controller.ts`, `members.controller.ts`, `openapi.ts` (all in `identity`), `apps/api/src/database/schema.ts` (generated), `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`
- Test: `newcomers.spec.ts`, `me.controller.spec.ts`

**Interfaces — Produces:**
- `noteJoin(db: Database, familyId: string, userId: string): Promise<void>`: never rejects; a failure is logged with `Logger('Members')`.
- `newcomersOf(db: Database, familyId: string, userId: string): Promise<string[]>`, `newcomersSeen(db: Database, familyId: string, userId: string): Promise<void>`.
- `GET /api/v1/me` gains the required `newcomers: string[]` (`[]` without an active family).
- `POST /api/v1/family/newcomers/seen`, `operationId: 'markNewcomersSeen'`, `@RequirePermission('asset', 'read')`, answers 204.

- [ ] **Step 1: Migration.** `up` adds nullable `alone_until timestamptz` to `member`, `down` drops it. Run `pnpm db:migrate && pnpm db:types`. Expected: `schema.ts` gains `aloneUntil: Timestamp | null` on `Member` and nothing else.

- [ ] **Step 2: Failing tests** in `newcomers.spec.ts`, with `startAuthApp`, `createFamily`, `createInvitation` and `addMember` from `testing.ts`. Read marks from the `member` row and names from `GET /api/v1/me`.
  - `a password sign-up marks the one who was alone`, `a passkey sign-up marks…` (as in `passkey-sign-up.spec.ts`), `an existing account accepting an invitation marks…`: the owner's `aloneUntil` equals the newcomer's `createdAt`; the newcomer's is null; the owner's `newcomers` is `[name]`, the newcomer's `[]`.
  - `the first member of an empty family marks nobody`.
  - `nobody is marked when there were two`: owner and member, a third joins, all three null.
  - `two joining at once are both named`: insert both member rows, then `Promise.all` of the two `noteJoin` calls in both orders; one mark, the earlier `createdAt`; `newcomers` holds both names, oldest first.
  - `one who joined and left is not named, and the next one is`.
  - `seen clears only the caller's mark and only in the active family; twice is fine`.
  - `a third member joining after it was seen brings nothing`.
  - `a failure to mark does not stop the sign-up`: `noteJoin` with a destroyed `Database` resolves.

- [ ] **Step 3: Run.** `pnpm --filter @swarm-keeper/api exec vitest run newcomers me.controller`. Expected: FAIL, `newcomers` missing.

- [ ] **Step 4: Implement.** The mark goes by the order of joining, not by a count, so it is right both inside and after the joining transaction and for two at once. One statement:

```sql
update member m
set alone_until = least(m.alone_until, n.created_at)  -- least() ignores null
from member n
where n.organization_id = :family and n.user_id = :user
  and m.organization_id = n.organization_id
  and (m.created_at, m.id) < (n.created_at, n.id)
  and not exists (
    select 1 from member o
    where o.organization_id = n.organization_id and o.id not in (m.id, n.id)
      and (o.created_at, o.id) < (n.created_at, n.id))
```

  Names: members of the family other than the caller with `created_at >= ` the caller's `alone_until`, by `created_at, id`. Call `noteJoin` after the membership is committed: in `afterAcceptInvitation`, and at the end of `user.create.after`. Better Auth runs that hook after the passkey registration's transaction, so there look up the new user's own membership; it serves both sign-ups.

- [ ] **Step 5: Run** the same command. Expected: PASS. Update the exact `/me` objects in `me.controller.spec.ts` with `newcomers: []`.
- [ ] **Step 6:** `pnpm openapi && pnpm api-client:build`, then the whole API suite: `pnpm --filter @swarm-keeper/api test`. Expected: PASS.
- [ ] **Step 7: Commit** `feat(api): remember who was alone when somebody joined`.

---

### Task 2: What the family sees, and making one's own private

**Files:**
- Create: `apps/api/src/modules/albums/shown.service.ts`, `shown.controller.ts`, `shown.spec.ts`
- Modify: `albums.module.ts`, `albums.service.ts` (export the "others' photos" check as a query both use), `albums/openapi.ts`, generated files

**Interfaces — Produces:**
- Schema `Shown`: `{ photos: integer, documents: integer, albums: integer, canHide: boolean }`, all required. `photos` counts photos and videos; trash is left out; `canHide` is true when at least one of them is the caller's to make private.
- `GET /api/v1/family/shown`, `operationId: 'getShownToFamily'` → `Shown`.
- `POST /api/v1/family/shown/hide`, `operationId: 'hideShownFromFamily'`, 200 → `Shown` (what is left); `409 NOT_ALONE` when the family has another member.
- Both `@RequirePermission('invitation', 'create')`.

- [ ] **Step 1: Failing tests** in `shown.spec.ts` with the kit of `albums.spec.ts`:
  - `counts photos and videos, documents and albums the family sees`: private, trashed and another family's items are not in it.
  - `makes the caller's own private and answers what is left`: own photo, video, document and album become private; the photo of somebody who has left (their account stays the owner) and the caller's album holding it stay; the answer is `{ photos: 1, documents: 0, albums: 1, canHide: false }`.
  - `writes the audit events of doing it one by one`: `asset.visibility { from: 'family', to: 'private' }` for each, `album.visibility` for the album.
  - `is refused once there are two members, and changes nothing`: 409 `NOT_ALONE`.
  - `waits for somebody who is joining`: a transaction inserts a member and stays open, the request is sent, the transaction commits; the request answers 409.
  - `a member and a viewer get 403`.
  - `more than 500 photos go in one request` (501 rows).

- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run shown`. Expected: FAIL with 404s.
- [ ] **Step 3: Implement** `ShownService.count(ctx)` and `ShownService.hide(ctx)`. `hide` is one `FamilyDb.run`: first `select … from organization where id = … for update` (a joining insert holds a key share on that row, so one waits for the other), then count the members, then `setVisibilityIn` in portions of `MAX_IDS`, then the caller's albums without others' photos, with `audit`.
- [ ] **Step 4: Run.** Expected: PASS. Regenerate openapi and the client; whole API suite PASS.
- [ ] **Step 5: Commit** `feat(api): count what the family sees and make one's own private`.

---

### Task 3: The session knows the look; the header follows

**Files:**
- Modify: `libs/web/core/src/auth/auth.service.ts`, `auth/testing.ts` and the other `MeResponse` fixtures (`newcomers: []`), `apps/web/src/app/shell/{shell.ts,shell.html,family-switcher.html}`, `apps/web/src/i18n/{en,ru}.json`
- Test: `auth.service.spec.ts`, `shell.spec.ts`

**Interfaces — Produces (on `AuthService`):**
- `personal: Signal<boolean>`: the active family has exactly one member; false without a family.
- `newcomers: Signal<string[]>`.
- `refreshIfOlder(ms: number): Promise<void>`: re-reads `/me` when the last answer, or failed attempt, is at least `ms` old.
- `newcomersSeen(): Promise<void>`: posts, then `refresh()`.

- [ ] **Step 1: Failing tests.**
  - `auth.service.spec.ts`: `personal goes by the active family` (1 → true, 2 → false, none → false, two families with 1 and 3 by the active one); `refreshIfOlder asks at most once in the time given` (fake timers, 60 000); `a failed re-read keeps the look` (a 0 and a 503 answer: `me()` and `personal()` unchanged, `signedIn()` true).
  - `shell.spec.ts`: `alone, the header has no family` (`[data-test="family"]` is null); `alone in one of two families, the switcher stays`; `alone, the menu offers to invite relatives` (`[data-test="menu-invite"]`, href `/settings/family`), absent with 4 members and absent without `invitation:create`; `coming back to the tab reads /me again` (dispatch `visibilitychange` with `visibilityState` `visible` → `refreshIfOlder(60000)`; `hidden` → no call).
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/web-core test` and `pnpm --filter @swarm-keeper/web test`. Expected: the new ones FAIL.
- [ ] **Step 3: Implement.** The menu item stands first, above Settings, icon `person_add`, key `shell.invite`: "Invite relatives" / "Пригласить близких". The switcher renders nothing when `personal()` and there is one family. The listener lives in `Shell`, next to the `BroadcastChannel`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the header of a personal archive`.

---

### Task 4: Photos and albums

**Files (in `libs/web`):**
- Modify: `ui/src/tiles/photo-tile.{ts,html}`; in `features/gallery/src`: `data-access/timeline-filter.ts`, `ui/{info-panel,album-card,album-form.dialog,add-to-album.dialog}.{ts,html}`, `feature/{timeline,album,albums,viewer}.page.{ts,html}`, `feature/add-to-album.ts`; `features/trash/src/feature/trash.page.{ts,html}`; `apps/web/src/i18n/gallery/{en,ru}.json`
- Test: the spec beside each

**Interfaces:**
- Consumes: `AuthService.personal`.
- Produces: `PhotoTile.locks = input(true)`, `AlbumCard.locks = input(true)`; `InfoPanel.personal = input(false)` and `InfoPanel.own = input(false)`; `AlbumFormData.personal?: boolean`, `AddToAlbumData.personal?: boolean`; `parseFilter(params, personal = false)`; the `show` section of `FILTER_SECTIONS` gains `family: true` (of use only with others in the family).

- [ ] **Step 1: Failing tests**, each with a pair "alone / together" where the thing exists today:
  - `photo-tile.spec.ts`: `locks` false → no `tile-private`, the star stays; no empty `.marks`.
  - `timeline-filter.spec.ts`: `parseFilter({show: 'private', kind: 'photo'}, true)` → `show: null, kind: 'photo'`.
  - `timeline.page.spec.ts`: alone, no "Whose" section, no condition for `?show=private`, no share or hide in the selection bar, no lock. `the look changes in place`: with a selection and a scrolled canvas, `memberCount` goes 1 → 2; the selection and scroll stay, no new `/timeline` or `/timeline/summary` request, locks appear. `Whose goes when the look becomes personal`: `?show=mine&kind=photo`, 2 → 1; one new summary request, with `kind` and without `owner`.
  - `album-form.dialog.spec.ts`, `add-to-album.dialog.spec.ts`: personal → no radio group and the result has `visibility: 'private'`; in "Add to album" a private album has no lock.
  - `add-to-album.spec.ts`: alone, a private photo into a family album → no question, `share: false`.
  - `album.page.spec.ts`: alone, no lock in the heading, no Show to family or Make private in the menu or the bar; no menu button when nothing else would be in it.
  - `viewer.page.spec.ts`: alone, neither `viewer-share` nor `viewer-hide`, also in the narrow menu; "Move to documents" stays.
  - `info-panel.spec.ts`: personal → no `info-visibility`; personal and own → label "Uploaded", the date, no name; personal and not own → the name, or "Former member".
  - `trash.page.spec.ts`: alone, no lock on a private item.
  - The missing photo and missing album texts do not mention private.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/web-ui --filter @swarm-keeper/feature-gallery --filter @swarm-keeper/feature-trash test`. Expected: the new ones FAIL.
- [ ] **Step 3: Implement.** `own` is `details.canChangeVisibility`: only the owner may change it. The albums list, the album and the viewer pass the look to every component they open.

| Key | en | ru |
| --- | --- | --- |
| `gallery.viewer.panel.uploaded` | Uploaded | Загружено |
| `gallery.viewer.missingAlone` | This photo isn't available. It may have been deleted. | Это фото недоступно. Возможно, его удалили. |
| `gallery.album.missingAlone` | This album isn't available. It may have been deleted. | Этот альбом недоступен. Возможно, его удалили. |

- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): photos and albums of a personal archive`.

---

### Task 5: Documents, uploads, downloads, profile

**Files (in `libs/web/features`):**
- Modify: `documents/src/ui/document-card.{ts,html}`, `documents/src/feature/{documents,document}.page.{ts,html}`; `upload/src/feature/{upload-indicator.ts,upload.page.ts}`; `downloads/src/feature/{downloads.page,archive.dialog}.{ts,html}`; `settings/src/feature/profile.page.{ts,html}`; the four i18n scopes
- Test: the spec beside each

**Interfaces:**
- Consumes: `AuthService.personal`, `AuthService.twoFactorRequired`.
- Produces: `DocumentCard.locks = input(true)`; `ArchiveDialogData.personal?: boolean`.

- [ ] **Step 1: Failing tests** (alone / together):
  - Documents: no `document-private`, and no empty `.meta` without a date; on the page no "Who sees it" row, no `doc-share` or `doc-make-private`; the empty and not-found texts without family.
  - Upload: a finished run with new files offers Show, and pressing it goes to `/`; with failures as well, only Details; no `upload-share` on the page.
  - Downloads: alone, one button `archive-all`, no `archive-mine` or `archive-family`; it opens the dialog with kind `family`; `with a password and no 2FA it asks for "mine"`; finished `mine` and `family` archives in the list are both called "Archive".
  - Profile: no hint under the birthday.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/feature-documents --filter @swarm-keeper/feature-upload --filter @swarm-keeper/feature-downloads --filter @swarm-keeper/feature-settings test`. Expected: the new ones FAIL.
- [ ] **Step 3: Implement.** *(call)* An owner with a password and no 2FA may not export the family's archive, so alone they get kind `mine`, with its own honest text.

| Key | en | ru |
| --- | --- | --- |
| `documents.empty.textAlone` | Upload scans and PDFs: passports, certificates, old letters. | Загрузите сканы и PDF: паспорта, свидетельства, старые письма. |
| `documents.page.notFound.textAlone` (beside today's text) | It may have been deleted. | Возможно, его удалили. |
| `downloads.archive.all` | Download archive | Скачать архив |
| `downloads.archive.allTitle`, `downloads.page.kind.all` | Archive | Архив |
| `downloads.archive.allText` (kind `family`) | All the photos, videos and documents in this archive, with their dates, places, albums and tags. | Все фото, видео и документы этого архива с датами, местами, альбомами и тегами. |
| `downloads.archive.allMineText` (kind `mine`) | All your photos, videos and documents, with their dates, places, albums and tags. | Все ваши фото, видео и документы с датами, местами, альбомами и тегами. |

- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): documents, uploads and downloads of a personal archive`.

---

### Task 6: The Family tab and the invitation

**Files (in `libs/web/features/family/src`):**
- Create: `feature/shown-note.{ts,html,scss}`, `feature/shown-note.spec.ts`
- Modify: `feature/family.page.{ts,html}`, `feature/invite.dialog.{ts,html}`, `data-access/family-api.ts`; `apps/web/src/i18n/family/{en,ru}.json`

**Interfaces:**
- Consumes: `Shown` and the routes of Task 2; `AuthService.personal`, `refresh()`.
- Produces: `FamilyApi.shown(): Promise<Shown>`, `FamilyApi.hideShown(): Promise<Shown>`; `<sk-shown-note />` without inputs, rendered by the invitation dialog only while personal.

- [ ] **Step 1: Failing tests.**
  - `family.page.spec.ts`: alone → the name, its pencil, Invite and the invitations; no role badge in the header, no `member` rows, no `leave` or `last-owner`, and `/family/members` and `/family/leave-preview` are not requested. Opening the tab calls `auth.refresh()`. When the look changes to together the list is requested and shown. Alone without 2FA, `two-factor-note` is there.
  - `shown-note.spec.ts`: nothing shown → nothing rendered; `{12, 0, 1, true}` → "12 photos, 1 album" and the button; pressing it → the rest from the answer; `canHide: false` → no button, the "former members" line; 409 `NOT_ALONE` → its text and `auth.refresh()`; another failure → its text, the button stays; a failed load → its text and Retry; the button is disabled while working.
  - `invite.dialog.spec.ts`: sending works while the note is loading, failed or shown; together → no request to `/family/shown`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/feature-family test`. Expected: the new ones FAIL.
- [ ] **Step 3: Implement.** Counts are joined with `Intl.ListFormat(lang, { type: 'unit' })`, zero ones left out. The note is `role="status"`, in the dialog's existing `.note` style.

| Key | en | ru |
| --- | --- | --- |
| `family.shown.text` | The new person will see at once what is already shown to the family: {what}. | Новый человек сразу увидит то, что уже показано семье: {what}. |
| `family.shown.photos` / `documents` / `albums` | # photo(s) / # document(s) / # album(s) | ICU: # фото / # документ, документа, документов / # альбом, альбома, альбомов |
| `family.shown.hide` | Make private | Сделать личными |
| `family.shown.others` | Former members added this, so it can't be made private. | Это добавили бывшие участники, поэтому сделать его личным нельзя. |
| `family.shown.joined` | Somebody has just joined, so nothing was changed. | К вам только что присоединились, поэтому ничего не изменилось. |
| `family.shown.failed` | Couldn't make them private. Try again. | Не удалось сделать личными. Попробуйте ещё раз. |
| `family.shown.loadFailed` | Couldn't check what the family already sees. | Не удалось проверить, что уже показано семье. |

- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): inviting from a personal archive`.

---

### Task 7: "Anna is now in your archive"

**Files (in `apps/web/src/app/shell`):**
- Create: `newcomers.dialog.{ts,html,scss}`, `newcomers.ts`, `newcomers.spec.ts`
- Modify: `shell.ts`, `apps/web/src/i18n/{en,ru}.json`

**Interfaces:**
- Consumes: `AuthService.newcomers`, `newcomersSeen()`, `activeFamily`.
- Produces: `announceNewcomers(state: { url: Signal<string>; switching: Signal<boolean> }): void`, called in the shell's injection context; `NewcomersDialog` with data `{ names: string[] }`, closing with `true` from OK.

- [ ] **Step 1: Failing tests** in `newcomers.spec.ts`:
  - `names one, or several with "and"`, en and ru.
  - `OK tells the server and it does not open again`.
  - `Escape and a click outside do not close it`.
  - `waits for another dialog to close`; `waits while a photo is open` (`/photos/x`, `/albums/a/photos/x`), then opens.
  - `if OK could not be sent, it does not open again on this page` (it returns the next time the app is opened).
  - `closes without telling the server when the active family changes`, and opens for the new one only if that has newcomers.
  - `the newcomers left while it waited`: it does not open.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/web test`. Expected: FAIL.
- [ ] **Step 3: Implement** with `disableClose: true`, focus on OK, the `lock` icon beside the first line.

| Key | en | ru |
| --- | --- | --- |
| `shell.newcomers.title` | {names} is / are now in your archive (plural by `count`) | {names} теперь в вашем архиве |
| `shell.newcomers.locked` | Photos, documents and albums with a lock are visible only to you. | Фото, документы и альбомы с замком видите только вы. |
| `shell.newcomers.how` | To show some, select them and press “Show to family”. | Чтобы показать их, выделите нужные и нажмите «Показать семье». |
| `shell.newcomers.ok` | OK | Понятно |

- [ ] **Step 4: Run.** Expected: PASS. The quoted button names equal `gallery.selection.share` in each language: assert it in the spec.
- [ ] **Step 5: Commit** `feat(web): tell the one who was alone that somebody joined`.

---

### Task 8: End to end, documents, the browser

**Files:**
- Create: `apps/web-e2e/tests/personal-archive.spec.ts`
- Modify: `apps/web-e2e/tests/owner.setup.ts`, `apps/web-e2e/support/api.ts`; `docs/architecture/{backend,frontend}.md`, `docs/design/README.md`, `docs/design/components/{FamilySwitcher,PhotoTile,DocumentCard}/README.md`, `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`

- [ ] **Step 1: The shared family stays a family.** `owner.setup.ts` creates one permanent relative after the state file is written, then posts `/api/v1/family/newcomers/seen` as the owner, so the older scenarios keep their locks and meet no dialog.
- [ ] **Step 2: Support.** `createFamily(name, email, locale)` in `support/api.ts`: inserts the organization and an owner invitation with `sql`, returns the invitation id. The scenario's owner signs up with a passkey, so no 2FA is needed.
- [ ] **Step 3: Scenario `an archive of one, then a relative joins`**, en and ru: the owner uploads a photo and makes an album; `/`, the viewer with its information, `/albums`, the album, `/documents`, `/settings/downloads` and `/settings/profile` contain none of the hooks `family`, `tile-private`, `album-private`, `viewer-share`, `info-visibility`, `archive-family`; invites from `menu-invite`; the relative joins and sees no photo and no album; the owner's page, brought to the front, gets the dialog with the relative's name; OK; a reload brings no dialog and shows the lock; the owner shows the photo, and the relative sees it.
- [ ] **Step 4: Scenario `what was shown before`**: a family photo and album set through the API; the note counts them, "Make private" empties it, the relative who then joins sees nothing.
- [ ] **Step 5: Run** `env -u PORT -u HOST pnpm e2e`. Expected: all pass (113 before, plus 4).
- [ ] **Step 6: Documents**, as the spec lists them: the mark, the names and the routes in `backend.md`; `personal`, where it is decided and the rule for `ui` layers in `frontend.md`; the glossary row "Personal archive / Личный архив"; the component READMEs; A12 settled in the roadmap.
- [ ] **Step 7: In the browser**, against the dev database (its family has one member) and with a temporary second member, removed afterwards: every page and state in the spec's list at 1440 and 375, light and dark, compact and large, en and ru. Look at each screenshot; fix and repeat.
- [ ] **Step 8: Everything:** `pnpm typecheck && pnpm test && pnpm build && pnpm lint`. Expected: exit 0.
- [ ] **Step 9: Commit** `test(web): a personal archive end to end` and `docs: the personal archive (A12)`.
