# Settings: Profile, Family Tab with Members, Family Name — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Settings gets four tabs (Profile · Appearance · Security · Family). Profile edits your name and birthday. Family holds the family's name (renamed with an audit event), your role, the members and invitations, and Leave.

**Architecture:**
- The settings tab bar moves into `apps/web` as a layout route. Its children load from `feature-settings` (profile, appearance, security) and `feature-family` (family).
- Leave and the family heading move from `feature-settings` into `feature-family`, which becomes the whole Family tab.
- API: `PATCH /me/profile`, `PATCH /family` (audited), and `GET /family/members` with birthdays (no year). Better Auth's `/organization/update` is closed.

**Tech Stack:** NestJS + Kysely + Postgres RLS; Better Auth 1.7.27; Angular 22 zoneless with Material (tabs, dialog, datepicker), Transloco and Vitest; Playwright.

**Spec:** `docs/superpowers/specs/2026-12-16-settings-profile-design.md`

## Global Constraints

- **Errors** are `{ code, params }`. Validation failures are 400 `INVALID_REQUEST { field }`.
- **Family names and user names** are trimmed and must be 1–100 characters.
- **Birthday** is `YYYY-MM-DD` or `null`. It must be a real calendar date, not after today (UTC) and not before `1900-01-01`. It is stored as a `date` column and read as text, never shifted by a time zone.
- **Others see the birthday as `MM-DD` only.** The year is visible only to the person themselves, in Profile.
- **Renaming the family** needs `organization:update` (owner and admin) and runs in `FamilyDb.run`. It writes `audit_event` `family.rename` with params `{ from, to }`, `targetType: 'family'` and target id = family id. An unchanged name writes nothing.
- **Better Auth `/organization/update`** goes into `CLOSED_PATHS` (403 `FORBIDDEN` for everyone).
- **After any route change:** run `pnpm openapi && pnpm api-client:build`, and export the new schema types from `libs/web/api-client/src/index.ts`.
- **Web rules:**
  - no literal text in templates; en and ru keys, checked by `pnpm lint`;
  - tokens only in styles;
  - OnPush and standalone components;
  - features never import each other; the app (`apps/web`) may import both.
- **Route kept working:** `/family/members` redirects to `/settings/family`.

## Review Focus

1. **A birthday typed by hand in Russian format** (`31.12.1980`), or in English format (`12/31/1980`), is understood in the matching interface language, and the date is not shifted a day by the browser's time zone. Covered by a Task 5 test of the date adapter and the `toIsoDate` helper.
2. **A viewer or member on the Family tab** sees the members list, but no invitations section, no row menus and no Edit for the name, and no request for invitations is made. That request would fail with 403, and the interceptor would show "not allowed". Covered by a Task 3 test.
3. **The family name after a rename** shows at once on the Family tab and in the shell header (`auth.refresh()`), and a rename to the same name gives no error. Covered by Task 4 tests.
4. **A person with no family** opening `/settings/family` sees the "not in any family" text, not a blank page or a redirect loop. Covered by a Task 3 test.
5. **Old links:** `/family/members` from earlier emails or bookmarks lands on `/settings/family`, and `/settings` opens Profile. Covered by a Task 2 `app.routes.spec` test.

---

### Task 1: API: birthday, profile, members list, family rename

**Files:**
- Create: `apps/api/migrations/<ts>_user_birthday.ts` (via `pnpm db:new user_birthday`): `alter table "user" add column birthday date`.
- Modify:
  - `apps/api/src/database/schema.ts` (via `pnpm db:types`);
  - `apps/api/src/database` type parser: OID 1082 (`date`) must be read as a string, if not already;
  - `apps/api/src/modules/identity/me.controller.ts`;
  - `members.controller.ts`, `members.service.ts`;
  - `organization-hooks.ts`;
  - `openapi.ts`.
- Test: `me.controller.spec.ts`, `members.spec.ts`, `organization-hooks.spec.ts`.

**Interfaces:**
- Produces:
  - `PATCH /api/v1/me/profile` (operationId `setProfile`): body `ProfileInput { name?: string; birthday?: string | null }`, response `Profile { name: string; birthday: string | null }`.
  - `GET /api/v1/me`: `user.birthday: string | null`.
  - `GET /api/v1/family/members` (operationId `listFamilyMembers`, `@RequirePermission('asset','read')`): response `FamilyMember[]` with `{ id, userId, name, email, role, createdAt, birthday: string | null /* 'MM-DD' */ }`, ordered by `createdAt`, then `id`.
  - `PATCH /api/v1/family` (operationId `renameFamily`, `@RequirePermission('organization','update')`): body `FamilyNameInput { name: string }`, response `FamilyName { id: string; name: string }`.
  - Exported parser `parseProfile(body: unknown): Partial<{ name: string; birthday: string | null }>`, with an injectable `today` for tests.

- [ ] **Step 1: Write the failing tests.**
  - `me.controller.spec.ts`:
    - `'saves a trimmed name and a birthday, and /me returns them'`: send `{ name: '  Мария ', birthday: '1980-12-31' }`, expect `{ name: 'Мария', birthday: '1980-12-31' }`, then `GET /me` shows `user.birthday === '1980-12-31'`.
    - `'null clears the birthday'`.
    - `it.each` 400 `INVALID_REQUEST`:
      - `{ name: '' }` → field `name`;
      - `{ name: 'x'.repeat(101) }` → `name`;
      - `{ birthday: '1980-02-30' }` → `birthday`;
      - `{ birthday: '1899-12-31' }` → `birthday`;
      - tomorrow → `birthday`;
      - `{ birthday: '31.12.1980' }` → `birthday`;
      - `{}` → field `body`.
  - `members.spec.ts`:
    - `'every member lists the family with birthdays but no years'`: a viewer gets 200, and a member with birthday `1980-12-31` shows as `'12-31'`.
    - `'an owner renames the family; the audit event names both names'`: expect `{ name: 'Новое имя' }`, and `organization.name` changed, with audit `family.rename { from, to }`.
    - `'an unchanged name writes no audit event'`.
    - `'a member may not rename the family'` → 403.
    - `'a blank or 101-character name is refused'` → 400 `INVALID_REQUEST { field: 'name' }`.
  - `organization-hooks.spec.ts`: extend the closed-routes test with `/organization/update` → 403 `FORBIDDEN`.
- [ ] **Step 2: Run them and watch them fail.**
  Run: `pnpm --filter @swarm-keeper/api exec vitest run src/modules/identity`
  Expected: FAIL (404 on the new routes, no `birthday` column).
- [ ] **Step 3: Implement.**
  - The migration. Run `pnpm db:migrate`, then `pnpm db:types`.
  - Check how `pg` reads `date` (OID 1082). If it gives a `Date`, add a type parser that returns the raw string, next to the existing one for `timestamp` (1114).
  - `parseProfile`, `setProfile` (also sets `updatedAt`), and `birthday` in `/me`.
  - In `MembersService`:
    - `list(ctx)`: joins `member` and `user` for `ctx.familyId`, returning `birthday` as `to_char(birthday, 'MM-DD')`.
    - `rename(ctx, name)`: in `FamilyDb.run`, reads the current name `for update`. If unchanged, it returns as is. Otherwise it updates `organization.name` and records the audit event.
  - Add `/organization/update` to `CLOSED_PATHS` and remove it from `ADMIN_PATHS`.
  - OpenAPI schemas `ProfileInput`, `Profile`, `FamilyMember`, `FamilyNameInput`, `FamilyName`; add `birthday` to `Me.user`.
- [ ] **Step 4: Run the tests until they pass, then regenerate the client.**
  Run: `pnpm --filter @swarm-keeper/api exec vitest run src/modules/identity && pnpm openapi && pnpm api-client:build`
  Expected: PASS.
  Then add `ProfileInput`, `Profile`, `FamilyMember`, `FamilyNameInput`, `FamilyName` to the `api-client` index.
- [ ] **Step 5: Commit** `feat(api): profile with birthday, family members list, audited family rename`. Include `schema.ts`, `openapi.json` and `schema.ts` of the api-client.

### Task 2: Web: settings tabs at the app level

**Files:**
- Create: `apps/web/src/app/settings/settings-layout.ts` (moved from `libs/web/features/settings/src/feature/settings.page.ts`, with its styles).
- Modify:
  - `apps/web/src/app/app.routes.ts`, `app.routes.spec.ts`;
  - `libs/web/features/settings/src/feature/settings.routes.ts`;
  - `libs/web/features/family/src/feature/family.routes.ts`;
  - `apps/web/src/app/shell/shell.html`, `shell.spec.ts`;
  - root `apps/web/src/i18n/{en,ru}.json`.
- Delete: `settings.page.ts` in `feature-settings`.

**Interfaces:**
- Produces:
  - Routes, under the shell: `settings` → `SettingsLayout`, with children:
    - `''` redirects to `profile`;
    - `family` loads `FAMILY_ROUTES`;
    - `''` loads `SETTINGS_ROUTES`.
  - `SETTINGS_ROUTES`: a componentless parent with `provideTranslocoScope('settings')` and children `profile`, `appearance`, `security`. Profile is a placeholder until Task 5: route `profile` → `ProfilePage` with a heading only.
  - `FAMILY_ROUTES`: `''` with `provideTranslocoScope('family')`, loading the members page for now. Task 3 replaces it with `FamilyPage`. No `permissionGuard`.
  - Top-level `{ path: 'family/members', redirectTo: '/settings/family' }`.
  - Tab keys move to root: `shell.settingsTitle` and `shell.tabs.{profile,appearance,security,family}`. `settings.title` and `settings.tabs.*` are removed from the settings scope.
  - The menu item `menu-members` and the key `shell.members` are removed.
  - Data-test hooks `tab-profile`, `tab-appearance`, `tab-security`, `tab-family`.

- [ ] **Step 1: Write the failing tests.**
  - `app.routes.spec.ts`:
    - `'/settings opens Profile'`: the router lands on `/settings/profile`.
    - `'/family/members lands on /settings/family'`.
    - `'the settings tabs are Profile, Appearance, Security, Family'`: render the layout and read the `tab-*` hooks in order.
  - `shell.spec.ts`: an owner's menu has no `menu-members`; replace the two existing `menu-members` expectations.
- [ ] **Step 2: Run and watch them fail.**
  Run: `pnpm --filter @swarm-keeper/web test`
  Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the routes, the layout, the menu and the keys described above.
  The settings Family tab (`feature-settings` `family.page`) leaves the settings routes here. Its files are deleted in Task 3.
- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/web test && pnpm lint`.
  Expected: PASS. `pnpm lint` includes the boundaries and the i18n keys.
- [ ] **Step 5: Commit** `feat(web): settings tabs at the app level, members under Settings → Family`.

### Task 3: Web: the Family tab in feature-family

**Files:**
- Create in `libs/web/features/family/src/`:
  - `feature/family.page.ts`, `.html`, `.scss` (replaces `members.page.*`);
  - `feature/leave.dialog.ts`, `.html` (moved from `feature-settings`);
  - `data-access/family-api.ts`, with `leave`, `leavePreview` and `list` (moved from `settings-api`).
- Modify:
  - `family.routes.ts`;
  - the family i18n files, `apps/web/src/i18n/family/{en,ru}.json`;
  - the settings i18n files: remove the `family.*` keys;
  - `feature-settings`: `settings-api.ts` keeps only `setPreferences`; `testing.ts`.
- Delete in `feature-settings`: `family.page.*`, `leave.dialog.*` and their specs.
- Test: `family.page.spec.ts` (from `members.page.spec.ts` and the settings `family.page.spec.ts`), `leave.dialog.spec.ts`.

**Interfaces:**
- Consumes: `GET /api/v1/family/members` (`FamilyMember[]`) from Task 1; `MembersApi.setRole` and `remove`.
- Produces:
  - `FamilyApi`:
    - `list(): Promise<FamilyMember[]>`;
    - `leavePreview(): Promise<LeavePreview>`;
    - `leave(): Promise<LeaveResult>`;
    - `rename(name: string): Promise<FamilyName>` (used in Task 4).
  - `FamilyPage`, top to bottom:
    - the `family-name` heading and `family-role`;
    - the `members` list, with each row's birthday as `Intl` day and month;
    - the `invitations` section and Invite, only with `invitation:create`;
    - row menus only with `member:update` or `member:delete`, as today;
    - the 2FA note, as today;
    - the `leave` section;
    - with no active family: `no-family` text only.
  - The members list comes from `FamilyApi.list()`, not `AuthService.listMembers()`.

- [ ] **Step 1: Write the failing tests** in `family.page.spec.ts`:
  - `'a viewer sees the members but no invitations, menus or Edit, and no invitations request'`: the fake `AuthService.listInvitations` must not have been called.
  - `'an owner sees invitations and member menus'` (the existing members-page tests, moved over).
  - `'birthdays show day and month in the interface language'`: `'12-31'` shows as `31 декабря` in `ru`.
  - `'no active family shows the no-family text only'`.
  - `'leaving reloads /me and goes home'` and `'the last owner sees the note, not the button'` (moved from settings).
- [ ] **Step 2: Run them and watch them fail.**
  Run: `pnpm --filter @swarm-keeper/web test`
  Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - Move the code and switch the list to `FamilyApi.list()`.
  - Load invitations only when `auth.can('invitation','create')`.
  - Move the leave-related i18n keys into the family scope (en and ru), keeping their ICU plurals.
- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/web test && pnpm lint && pnpm typecheck`.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the Family tab holds members, invitations and leaving`.

### Task 4: Web: rename the family

**Files:**
- Create: `libs/web/features/family/src/feature/family-name.dialog.ts`, `.html`.
- Modify: `family.page.*`, `family-errors.ts`, the family i18n files.
- Test: `family-name.dialog.spec.ts`, `family.page.spec.ts`.

**Interfaces:**
- Consumes: `FamilyApi.rename` (Task 3), `PATCH /api/v1/family` (Task 1).
- Produces:
  - Hook `edit-family-name` (only with `organization:update`), which opens `FamilyNameDialog`.
  - The dialog: `data { name }`, field `family-name-input`, buttons `save-family-name` and `cancel-family-name`.
  - Save is disabled when the trimmed value is empty, over 100 characters, or unchanged.
  - It closes with the trimmed name, or `undefined`.

- [ ] **Step 1: Write the failing tests.**
  - The dialog:
    - `'Save stays disabled for blank, over-long or unchanged names'`;
    - `'closes with the trimmed name'`.
  - The page:
    - `'renaming calls the API, refreshes /me and shows the snack'`: expect `api.rename('Новое')`, `auth.refresh` called, and a snack with `family.renamed`.
    - `'a member sees no Edit'`.
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.
- [ ] **Step 3: Implement** the dialog and the page action. On an error, show the snack from `errorKey(code)`.
- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/web test && pnpm lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): owners and admins rename the family`.

### Task 5: Web: the Profile tab

**Files:**
- Create in `libs/web/features/settings/src/`:
  - `feature/profile.page.ts`, `.html`;
  - `data-access/profile-date.ts`: the date adapter and the ISO helpers.
- Modify: `settings-api.ts` (adds `setProfile`), `settings.routes.ts`, the settings i18n files.
- Modify: `libs/web/core/src/auth/auth.service.ts`: `MeResponse.user.birthday: string | null`.
- Test: `profile.page.spec.ts`, `profile-date.spec.ts`.

**Interfaces:**
- Consumes: `PATCH /api/v1/me/profile` (Task 1).
- Produces:
  - `SettingsApi.setProfile(input: ProfileInput): Promise<Profile>`.
  - `toIsoDate(d: Date): string`, from the local calendar fields with no UTC conversion.
  - `fromIsoDate(s: string): Date`, local midnight.
  - `class ProfileDateAdapter extends NativeDateAdapter`. Its `parse(value)` understands `dd.mm.yyyy` when the locale starts with `ru`, and `mm/dd/yyyy` otherwise, and returns `null` for anything else. Its locale follows `AppearanceService` / Transloco's active language via `setLocale`.
  - It is provided on the profile route with `provideNativeDateAdapter()` and `{ provide: DateAdapter, useClass: ProfileDateAdapter }`.
  - Profile form hooks: `profile-name`, `profile-birthday` (Material datepicker input plus toggle), `clear-birthday`, `save-profile`. Signal Forms.
  - Save is disabled while invalid or unchanged.
  - On success: `auth.refresh()` and the snack `settings.profile.saved`.

- [ ] **Step 1: Write the failing tests.**
  - `profile-date.spec.ts`:
    - `'parses 31.12.1980 in ru and 12/31/1980 in en to the same local date'`;
    - `'refuses 31.02.1980 and free text'`;
    - `'toIsoDate keeps the calendar day at local midnight'`: `toIsoDate(new Date(1980, 11, 31)) === '1980-12-31'`.
  - `profile.page.spec.ts`:
    - `'shows the name and birthday from /me'`;
    - `'saves the trimmed name and the ISO birthday'`: expect `setProfile({ name: 'Мария', birthday: '1980-12-31' })`;
    - `'clearing the birthday saves null'`;
    - `'a blank name keeps Save disabled'`;
    - `'a failed save shows the error text'`.
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The datepicker has `max` = today and `min` = 1900-01-01, matching the server.
  - The keys go under `settings.profile.*` (en and ru).
- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/web test && pnpm lint && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): Profile tab with name and birthday`.

### Task 6: e2e and docs

**Files:**
- Modify:
  - `apps/web-e2e/tests/members.spec.ts` and `security-two-factor.spec.ts`: change `/family/members` to `/settings/family`;
  - `member-lifecycle.spec.ts`: Leave is now on the family tab (same URL; check the hooks);
  - `trash.spec.ts`, if it uses removed hooks.
- Create: `apps/web-e2e/tests/settings-profile.spec.ts`.
- Docs:
  - `docs/architecture/frontend.md`: the routes table, the user menu, the Settings and Family sections;
  - `docs/architecture/backend.md`: the routes and `family.rename`;
  - `docs/architecture/authentication.md`: `/organization/update` is closed;
  - the roadmap: a line for this step.

- [ ] **Step 1: Write the e2e scenarios:**
  - `'a member edits their name and birthday, and both survive a reload'`. The birthday is typed in the page's language format.
  - `'the owner renames the family and the Family tab shows the new name'`. It never renames `OWNER.family`, because specs running in parallel find it by name and check its name in email subjects.
    - Through `sql`, it inserts a family of its own (an `organization` row with a unique slug, and the owner as `owner` in `member`).
    - It signs in the owner (with the 2FA secret) and makes that family active with `POST /api/auth/organization/set-active` from the page's request context.
    - Then it renames the family in `/settings/family`.
  - `'/family/members opens Settings → Family'`.
- [ ] **Step 2: Run** `CI=1 pnpm e2e`. Expected: all pass.
- [ ] **Step 3: Update the docs**, then run `pnpm lint && pnpm typecheck && pnpm test`. Expected: PASS.
- [ ] **Step 4: Commit** `test(e2e): profile and family name` and `docs: settings profile and family tab`.
