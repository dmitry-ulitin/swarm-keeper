# Member Lifecycle (A6c) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Change role, remove a member, leave a family, get private files back on return, a Settings page with language and size, and the five deferred 6b minors.

**Architecture:** The member lifecycle lives in the API's `identity` module: our own routes, each one `FamilyDb.run` transaction that changes the `member` row, puts private files on the 30-day clock, and writes the audit events; the email goes after the commit. Better Auth's `update-member-role`, `remove-member` and `leave` are refused in `organizationHooks`. Rejoining restores files in Better Auth's `afterAcceptInvitation` hook, and the nightly purge (assets module, which may import identity) restores as a safety net first. The web calls the new routes with `HttpClient` and the api-client types, the way `ViewerApi` does.

**Tech Stack:** NestJS + Kysely + Postgres RLS, Better Auth 1.7.27 (organization plugin), nodemailer emails (`identity/auth-emails.ts`), Angular 22 (zoneless, OnPush, Material, Transloco), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-16-member-lifecycle-design.md`

## Global Constraints

- **Errors** are `{ code, params }`. Reuse `FORBIDDEN`, `NOT_FOUND`, `SINGLE_ROLE_REQUIRED`, `INVALID_REQUEST`. New codes: `CANNOT_MANAGE_SELF` (403) and `LAST_OWNER` (409).
- **Audit events** go in the same transaction:
  - `member.role` `{ from, to }`;
  - `member.remove` `{ role }`;
  - `member.leave` `{ role }`;
  - per asset: `asset.delete` and `asset.restore`, with no params.
  - No event and no response ever carries a count of someone else's private files.
- **`member` and `session`** are Better Auth tables without RLS. Every query on them filters by `organization_id` = the family explicitly.
- **Routes:**
  - every route has `@ApiOperation({ operationId })` and schemas in `identity/openapi.ts`;
  - run `pnpm openapi && pnpm api-client:build` and commit both outputs;
  - export the new schema types from `libs/web/api-client/src/index.ts`.
- **Hidden trash:** a removed or leaving member's live `private` assets get `deleted_at = now`, `deleted_by` = the actor, `updated_at = now` and `trashed_with_member = true`. `filesDeleteAt` = now + `TRASH_DAYS` (30) days.
- **Web:**
  - no literal text in templates; en + ru for every key, ICU where a count appears;
  - tokens only in styles; OnPush; features never import each other.
- **Docs** (`backend.md`, `authentication.md`, `frontend.md`, roadmap) are updated in the task that changes the behavior they describe.

## Review Focus

1. **A removed member's own trash.** A private asset the member had already trashed keeps its own `deleted_at`, is not marked, and is not restored on return. A family asset of theirs is never touched.
2. **Returning when the same bytes are already live.** A marked asset whose owner already has a live asset with the same blob stays in the trash, unmarked, and expires normally. It must not violate the owner+blob unique index.
3. **Two owners demoting each other at once.** Both transactions lock the family's owner rows in id order, so one of them gets `LAST_OWNER`; the family never ends up with zero owners.
4. **The removed person's open browser tab.**
   - Their next request has no member row: archive routes answer 403/404.
   - `/me` answers with another family, or with none.
   - The app shows the no-family home page instead of failing.
5. **A Better Auth path that bypasses us.** `/organization/update-member-role`, `/organization/remove-member` and `/organization/leave` all return 403 `FORBIDDEN`, for owners too, with bearer or cookie.

---

### Task 1: Hidden trash for a member's private files

**Files:**
- Create: `apps/api/migrations/<timestamp>_trashed_with_member.ts` (via `pnpm db:new trashed_with_member`)
- Modify: `apps/api/src/database/schema.ts` (via `pnpm db:types`)
- Create: `apps/api/src/modules/identity/member-files.ts`
- Test: `apps/api/src/modules/identity/member-files.spec.ts`
- Modify: `apps/api/src/modules/identity/index.ts`

**Interfaces:**
- Produces:
  - `trashPrivateFiles(trx: Transaction<DB>, familyId: string, memberUserId: string, actorId: string, now: Date): Promise<number>` returns the number of assets trashed. The number is used only for the leaving member's own preview count, never returned to others.
  - `restoreMemberFiles(trx: Transaction<DB>, familyId: string, memberUserId: string): Promise<string[]>` returns the restored ids.
  - `countPrivateFiles(trx, familyId, userId): Promise<number>` counts live private assets.
  - `restoreMemberFiles` is exported from `identity/index.ts`.

- [ ] **Step 1: Migration.** Add `alter table asset add column trashed_with_member boolean not null default false`, with a matching `down`. Then run `pnpm db:migrate && pnpm db:types`.
- [ ] **Step 2: Write failing tests** in `member-files.spec.ts`. Use the asset helpers of `assets/testing.ts` / `people.testing.ts` and run inside `FamilyDb.run`.
  - `'trashes only the member's live private assets and marks them'`: given private A, family B, and private C already trashed by the member, it returns 1. A has `deletedAt` set, `deletedBy` = actor, and `trashedWithMember` true. B and C are unchanged. There is one `asset.delete` audit event, for A, with actor = actor.
  - `'restores marked assets and writes asset.restore'`: after trash then restore, A is live and unmarked, `deletedBy` is null, and there is an `asset.restore` event with actor = the member. C stays trashed.
  - `'leaves a marked asset in the trash, unmarked, when the owner has the same bytes live'`: a marked A plus a live A2 on the same blob and owner. A is not returned, stays trashed, and `trashedWithMember` becomes false.
  - `'does nothing in another family'`: marked assets of the same user in family 2 are untouched.
- [ ] **Step 3: Run.** `pnpm --filter @swarm-keeper/api test member-files`. Expected: FAIL (module missing).
- [ ] **Step 4: Implement `member-files.ts`.** Update with `.where('familyId','=',familyId)` and the owner filter, and lock with `forUpdate().orderBy('id')` before updating. The duplicate check is the one `TrashService.restore` uses (live asset with the same `blobId` and `ownerId`).
- [ ] **Step 5: Run.** Expected: PASS. Then `pnpm --filter @swarm-keeper/api test`: PASS.
- [ ] **Step 6: Commit.** `feat(api): hidden trash for a leaving member's private files`

### Task 2: Change role — `POST /family/members/:memberId/role`

**Files:**
- Create: `apps/api/src/modules/identity/member-rules.ts`, `members.service.ts`, `members.controller.ts`
- Test: `apps/api/src/modules/identity/members.spec.ts`
- Modify: `identity/identity.module.ts`, `identity/openapi.ts`, `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`, `libs/web/api-client/src/index.ts`

**Interfaces:**
- Produces:
  - `checkManage(actor: { userId: string; role: FamilyRole }, target: { userId: string; role: FamilyRole }, newRole?: FamilyRole): void`. It throws `CANNOT_MANAGE_SELF` when actor = target, and `FORBIDDEN` when an admin touches an owner or a non-owner grants owner.
  - `MembersService.setRole(ctx: FamilyContext, memberId: string, role: FamilyRole): Promise<{ id: string; role: FamilyRole }>`
  - Route: `operationId: 'setMemberRole'`, `@RequirePermission('member','update')`, `@HttpCode(200)`. Body schema `MemberRoleInput { role }`, response `MemberRoleResult { id, role }`, `@ApiErrors(400,403,404,409)`.
  - Private helper `lockOwners(trx, familyId)`: `select id from member where organization_id = $1 and role = 'owner' order by id for update`.

- [ ] **Step 1: Write failing tests** in `members.spec.ts`, through HTTP like `sessions.controller.spec.ts`. Owners and admins there need 2FA; use that spec's helpers.
  - `'an owner makes a member admin and the audit says from/to'`: 200 `{ id, role: 'admin' }`, the member row is updated, and there is a `member.role` event `{ from: 'member', to: 'admin' }`.
  - `'an unchanged role answers without an audit event'`
  - `'an admin cannot touch an owner'` → 403 FORBIDDEN.
  - `'an admin cannot grant owner'` → 403 FORBIDDEN.
  - `'nobody changes their own role'` → 403 CANNOT_MANAGE_SELF.
  - `'a list or unknown role'` → 400 SINGLE_ROLE_REQUIRED.
  - `'a member of another family'` → 404 NOT_FOUND `{ id }`.
  - `'a plain member is refused'` → 403.
  - `'demoting the other owner when only it and the caller are owners works; the last owner cannot be demoted'`: build the last-owner case by making the caller admin through SQL after the setup, so they can't demote the one owner. Expect 403 FORBIDDEN (an admin can't touch an owner). Then call the service directly with two owners racing (`Promise.all` of A demotes B and B demotes A) and expect exactly one `LAST_OWNER`.
- [ ] **Step 2: Run.** `pnpm --filter @swarm-keeper/api test members`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - In one `FamilyDb.run`: `lockOwners`, then load the target row by `id` and `organizationId` (404 if missing) and the actor's row.
  - Then `checkManage`. If the role is unchanged, return.
  - If the target is an owner and the new role isn't owner and the locked owners count is ≤ 1, throw `LAST_OWNER`.
  - Then update and audit.
  - Register the controller in `IdentityModule`.
- [ ] **Step 4: Regenerate.** `pnpm openapi && pnpm api-client:build`, and export `MemberRoleInput` / `MemberRoleResult` from the api-client index.
- [ ] **Step 5: Run** the API tests and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 6: Commit.** `feat(api): change a member's role`

### Task 3: Remove a member — `DELETE /family/members/:memberId` and the email

**Files:**
- Modify:
  - `identity/members.service.ts`, `identity/members.controller.ts`
  - `identity/mailer.ts` (interface + `LoggingMailer`), `identity/smtp-mailer.ts`
  - `identity/auth-emails.ts`; `compose` makes `action` optional
  - `identity/mail/i18n/en.json`, `ru.json`
  - `identity/openapi.ts`, the generated files
- Test: `members.spec.ts`, `auth-emails.spec.ts`

**Interfaces:**
- Consumes: `trashPrivateFiles` (Task 1), `checkManage` and `lockOwners` (Task 2).
- Produces:
  - `MembersService.remove(ctx, memberId): Promise<{ removed: true; filesDeleteAt: string }>`
  - Route `operationId: 'removeMember'`, `@RequirePermission('member','delete')`, `@HttpCode(200)`, response `MemberRemoved`.
  - `Mailer.memberRemoved(input: FamilyExitMail)`, `Mailer.memberLeft(input: FamilyExitMail)`, where `FamilyExitMail = { email; locale; familyName; filesDeleteAt: Date }`.
  - `memberRemovedEmail` / `memberLeftEmail` in `auth-emails.ts`.

- [ ] **Step 1: Write failing tests.**
  - `members.spec.ts`, `'an owner removes a member: access ends, private files go to the hidden trash, family files stay'`:
    - 200 `{ removed: true, filesDeleteAt }`, about 30 days ahead;
    - the member row is gone;
    - the member's sessions with this `activeOrganizationId` now have null;
    - their private asset is trashed and marked, their family asset is live;
    - a `member.remove` `{ role: 'member' }` event exists;
    - one email in Mailpit to the member (use the existing Mailpit helper) contains the family name and the date.
  - `'removing writes no file count anywhere'`: the response keys are exactly `removed` and `filesDeleteAt`, and the `member.remove` params are exactly `{ role }`.
  - `'a failed email does not fail the removal'`: with a mailer that throws, still 200.
  - The rule cases (self, admin→owner, last owner, other family) are covered once through `checkManage`: one test each for self → `CANNOT_MANAGE_SELF` and other family → 404.
  - `auth-emails.spec.ts`:
    - `'the removal email in ru names the family and the erase date, and offers no link'`;
    - `'the leave email in en'`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Transaction: `lockOwners`, load and check, `LAST_OWNER` if the target is the last owner, `trashPrivateFiles`, delete the member row, `update session set active_organization_id = null where user_id = target and active_organization_id = family`, audit.
  - After the commit: `mailer.memberRemoved(...)` in a try/catch that logs. The user's `email` and `locale` are read before the transaction.
  - Email texts (en and ru) with the content from the spec's Email section. Dates use `Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' })`.
- [ ] **Step 4: Regenerate.** OpenAPI and the client; export `MemberRemoved`.
- [ ] **Step 5: Run** the API tests and typecheck. Expected: PASS.
- [ ] **Step 6: Commit.** `feat(api): remove a member, with the hidden trash and an email`

### Task 4: Leave a family, and close Better Auth's member routes

**Files:**
- Modify: `identity/members.service.ts`, `identity/members.controller.ts`, `identity/organization-hooks.ts`, `identity/openapi.ts`, the generated files
- Test: `members.spec.ts`, `organization-hooks.spec.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `MembersService.leave(ctx): Promise<{ left: true; filesDeleteAt: string }>`
  - `MembersService.leavePreview(ctx): Promise<{ privateFiles: number; filesDeleteAt: string; lastOwner: boolean }>`
  - Routes `POST /family/leave` (`operationId: 'leaveFamily'`) and `GET /family/leave-preview` (`operationId: 'getLeavePreview'`), both `@RequirePermission('asset','read')` so viewers may call them and no 2FA applies.
  - Schemas `LeaveResult` and `LeavePreview`.

- [ ] **Step 1: Write failing tests.**
  - `'a member leaves: same hidden trash, member.leave, email worded for leaving'`
  - `'a viewer can leave'`
  - `'the last owner cannot leave'` → 409 LAST_OWNER, with the preview showing `lastOwner: true`.
  - `'the preview counts only the caller's own live private files'`: the caller has 2 private, 1 family and 1 trashed private, so `privateFiles` = 2.
  - `organization-hooks.spec.ts`: `'Better Auth's update-member-role, remove-member and leave are refused for everyone'` → 403 `FORBIDDEN` for an owner with 2FA. Replace the existing cases that expected those routes to work.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `leave` reuses the removal path through a private `exit(trx, ctx, target, actorId, action)`.
  - In `organizationHooks`, a `CLOSED_PATHS` set is checked first and throws `APIError('FORBIDDEN', { code: 'FORBIDDEN' })`.
  - Remove `update-member-role` and `remove-member` from `ADMIN_PATHS`/`ROLE_PATHS` where no longer reachable.
- [ ] **Step 4: Regenerate**, run the API tests and typecheck. Expected: PASS.
- [ ] **Step 5: Docs.**
  - `docs/architecture/backend.md` section 6, "A member leaving": the hidden trash with the mark, the restore on return with its nightly safety net, the email, and the routes.
  - A new numbered item in its API list "Member lifecycle (A6c)" covering the four routes with their codes.
  - The audit privacy rule: listing audit events never shows an event about a private asset to anyone but its owner.
  - `docs/architecture/authentication.md`: the roles table names our routes, the checklist notes the three closed Better Auth routes.
- [ ] **Step 6: Commit.** `feat(api): leave a family; Better Auth's member routes are closed`

### Task 5: Files come back on return

**Files:**
- Modify: `identity/create-auth.ts` (organization plugin `organizationHooks.afterAcceptInvitation`), `assets/trash/purge-expired.ts`
- Test: `identity/members.spec.ts` (rejoin), `assets/trash/purge-expired.spec.ts`

**Interfaces:**
- Consumes: `restoreMemberFiles` (Task 1, from `identity/index.ts` in assets).

- [ ] **Step 1: Write failing tests.**
  - `'a removed member accepting a new invitation gets their private files back'`: remove, invite the same email, then accept through `/api/auth/organization/accept-invitation` as that user. The private asset is live and unmarked.
  - `purge-expired.spec.ts`: `'restores marked files of an owner who is a member again before purging'`. Insert a marked asset with `deleted_at` 31 days ago whose owner has a member row. After `run()` it is live. A marked asset whose owner is not a member is purged.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The hook runs `FamilyDb.run({ familyId: organization.id, userId: member.userId }, trx => restoreMemberFiles(...))` and logs any error without failing the acceptance. `createAuth` already has `db`; build a `FamilyDb` from it the way `PurgeExpired` gets one, or use `db` with the same `set_config` helper that `FamilyDb` exposes.
  - In `PurgeExpired.run`, per family and before the purge loop: select the distinct `owner_id` of marked trashed assets that have a member row in that family, and call `restoreMemberFiles` for each.
- [ ] **Step 4: Run** the API tests. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(api): a returning member gets their private files back`

### Task 6: `PATCH /me/preferences`

**Files:**
- Modify: `identity/me.controller.ts`, `identity/openapi.ts`, the generated files
- Test: `identity/me.controller.spec.ts`

**Interfaces:**
- Produces: `operationId: 'setPreferences'`, session only (no family). Body `PreferencesInput { locale?: 'en'|'ru'; uiSize?: 'compact'|'large' }`, response `Preferences { locale, uiSize }`. An invalid value is 400 `INVALID_REQUEST { field }`. An empty body answers the current values.

- [ ] **Step 1: Write failing tests.**
  - `'saves the language and size and /me shows them'`
  - `'refuses de'` → 400 `{ code: 'INVALID_REQUEST', params: { field: 'locale' } }`
  - `'refuses huge'` → `field: 'uiSize'`
  - `'works for a user in no family'`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the update on `user` by the session's user id. Not audited: a personal setting is not an archive change.
- [ ] **Step 4: Regenerate**, run, and commit `feat(api): save the interface language and size`.

### Task 7: Web — members page actions

**Files:**
- Create:
  - `libs/web/features/family/src/data-access/members-api.ts`
  - `feature/role.dialog.ts` (+ html)
  - `feature/role.dialog.spec.ts`
- Modify:
  - `feature/members.page.ts`, `.html`, `.spec.ts`
  - `data-access/family-errors.ts`, `data-access/index.ts`
  - `apps/web/src/i18n/family/en.json`, `ru.json`
  - `feature/testing.ts`

**Interfaces:**
- Produces: `MembersApi.setRole(memberId: string, role: FamilyRole): Promise<MemberRoleResult>`, `MembersApi.remove(memberId: string): Promise<MemberRemoved>`.

- [ ] **Step 1: Write failing tests.**
  - `role.dialog.spec.ts`:
    - `'an owner sees four roles with the current one chosen; an admin three'`
    - `'Save returns the chosen role; Cancel returns nothing'`
  - `members.page.spec.ts`:
    - `'Change role saves through the API, says "<name> is now <role>" and reloads'`
    - `'LAST_OWNER shows its text'`
    - `'Remove asks first, then removes, says "<name> was removed" and reloads'`
    - `'declining the removal calls nothing'`
    - `'the not-implemented text is gone'`
- [ ] **Step 2: Run.** `pnpm --filter @swarm-keeper/web test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The dialog lists `inviteRoles(actorRole)` with role names from the existing role texts.
  - Removal uses the existing `ConfirmDialog` with a danger confirm and the spec's text, with the 30 days stated.
  - Error codes `LAST_OWNER`, `CANNOT_MANAGE_SELF` and `FORBIDDEN` get texts in `family-errors.ts`.
  - Delete `notImplemented()` and the `family.notImplemented` key.
  - Keep the `t(...)` key comments current.
- [ ] **Step 4: Run** the web tests and `pnpm lint`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(web): change a member's role and remove a member`

### Task 8: Web — Settings page: Appearance, Security, Family; user menu; no-family home

**Files:**
- Create in `libs/web/features/settings/src/`:
  - `feature/settings.page.ts` (+ html, scss): the tabs shell with `mat-tab-nav-bar` and a router outlet;
  - `feature/appearance.page.ts` (+ html, spec);
  - `feature/family.page.ts` (+ html, spec);
  - `data-access/settings-api.ts`.
- Modify:
  - `feature/settings.routes.ts`
  - `libs/web/core/src/auth/auth.service.ts`: `refreshMe()` if it is missing, and a `leaveFamily` flow that reloads `/me`
  - `apps/web/src/app/shell/shell.html` and its spec
  - `libs/web/features/gallery/src/feature/timeline.page.html` and its spec, for the no-family text
  - i18n `settings`, `shell` and `gallery` en/ru

**Interfaces:**
- Produces:
  - `SettingsApi.setPreferences(input: PreferencesInput): Promise<Preferences>`
  - `SettingsApi.leavePreview(): Promise<LeavePreview>`
  - `SettingsApi.leave(): Promise<LeaveResult>`
  - Routes under `/settings`: `''` redirects to `appearance`; `appearance`, `security`, `family`.

- [ ] **Step 1: Write failing tests.**
  - Appearance:
    - `'switching to Русский applies at once and saves'`: `AppearanceService.lang()` is `ru` and `setPreferences({ locale: 'ru' })` is called.
    - `'a failed save switches back and says so'`
    - `'large size applies and saves'`
  - Family:
    - `'shows the family name and the role'`
    - `'Leave shows the preview count and date, then leaves and reloads /me'`
    - `'with no private files the count line is left out'`
    - `'the last owner sees the note, not the button'`
  - Shell spec: `'the menu has Settings → /settings, not Security'`.
  - Timeline spec: `'without a family the home page says how to get an invitation'`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - After leaving: `AuthService` reloads `/me`, then navigates to `/`. The timeline page shows the family's timeline or the no-family text (`gallery.noFamily` becomes "You are not in any family. Ask a family member for an invitation." / "Вы не состоите ни в одной семье. Попросите приглашение у кого-нибудь из семьи.").
  - The shell menu item `menu-settings` with the `settings` icon. Add it to `libs/web/ui/icons.json` and run `pnpm icons:build` if it is missing.
- [ ] **Step 4: Run** the web tests and lint. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(web): Settings with appearance and leaving a family`

### Task 9: The deferred 6b minors

**Files:**
- Modify:
  - `libs/web/features/settings/src/feature/security.page.ts`, `.html`, `.spec.ts`
  - `libs/web/features/settings/src/data-access/settings-errors.ts`
  - `libs/web/features/settings/src/ui/backup-codes.ts` (+ spec)
  - `libs/web/core/src/auth/auth.service.ts` (+ spec)
  - i18n `errors`/`settings` en/ru

- [ ] **Step 1: Write failing tests**, one per minor:
  - `'turning 2FA on or off reloads the sessions'`
  - `'an empty IP shows the unknown text'` (`ipAddress: ''`)
  - `'resending keeps the invitation's uiSize and locale'` (`AuthService.resendInvitation` passes `uiSize: row.uiSize`)
  - `'TOTP_ALREADY_ENABLED has its own text'`
  - `'the backup-code download revokes its URL only after the click has been handled'` (revoke in a `setTimeout`, checked with fake timers)
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `this.sessions.reload()` after enable and disable.
  - `session.ipAddress || unknownIp`.
  - `uiSize` in the resend input.
  - `TOTP_ALREADY_ENABLED` added to `KNOWN` with texts.
  - `setTimeout(() => URL.revokeObjectURL(url), 0)`.
- [ ] **Step 4: Run** and commit `fix(web): the deferred 6b minors`.

### Task 10: End to end and docs

**Files:**
- Create: `apps/web-e2e/tests/member-lifecycle.spec.ts`
- Modify: existing e2e specs that open `menu-security` (search `menu-security`), `docs/architecture/frontend.md`, `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`

- [ ] **Step 1: Write the e2e** (both languages):
  - **Change role and remove:** the owner (with 2FA, as the existing members e2e signs in) opens `/family/members`, makes a member admin (the badge changes), then removes them. Mailpit has the removal email to that address with the family name. The removed member's own page, reloaded, shows the no-family text.
  - **Leave and come back:**
    - A member uploads one file (it stays private) and leaves from Settings → Family. The confirmation shows 1 private file.
    - The owner invites the same email again, and the member accepts while signed in.
    - The file is back on the member's timeline.
  - **Settings → Appearance:** switch to the other language, the page's texts change, a reload keeps it.
- [ ] **Step 2: Fix older e2e** that used `menu-security` to go through `menu-settings` and then the Security tab.
- [ ] **Step 3: Run.** `pnpm e2e` with the infrastructure up. Expected: all pass.
- [ ] **Step 4: Docs.**
  - `frontend.md`:
    - the routes table: `/settings` with three tabs, `/settings/family`;
    - the members page: Change role and Remove, with "Not implemented yet" removed;
    - the user menu;
    - the no-family home.
  - Roadmap A6c: a Settled line, and Deferred: **download of a removed or leaving member's private files from the email (required, with the archive export)**, account deletion.
- [ ] **Step 5: Run** `pnpm lint && pnpm typecheck && pnpm test`. Expected: PASS.
- [ ] **Step 6: Commit** `test(e2e): member lifecycle` and `docs: member lifecycle in the architecture docs and roadmap`.
