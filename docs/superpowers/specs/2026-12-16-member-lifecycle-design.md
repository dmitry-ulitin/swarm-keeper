# A6c. Member lifecycle — design

Archive roadmap step A6c (`docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`). Status: draft for the owner's approval.

## Intent

The family must run itself: an owner or admin fixes a wrong role or removes someone from the family on `/family/members`, without the operator or a server script. Today both menu items there answer "Not implemented yet".

Removing someone must never be a silent loss for that person. Their private files are invisible to the person removing them, so the removed person is told by email what happens to those files, and when.

## Goals

- **Change role** and **Remove from family** work on `/family/members` for the people who may manage that member.
- Removing a member:
  - ends their access to the family at once;
  - keeps their family files with the family;
  - moves their private files to a hidden trash, erased 30 days later;
  - emails them the date of that erasure.
- A removed member who is invited back within those 30 days gets their private files back.
- Every role change and removal is in the audit log, in the same transaction as the change.
- Anyone can **leave a family** on their own (an invitation accepted by mistake, or a decision to go), with the same handling of their files and the same email.
- A **Settings** page reachable from the user menu, with the language and interface size switches that `frontend.md` promised (`/settings/appearance`) and never got, the existing Security page, and a Family tab with "Leave family".
- The deferred 6b minors on the same screens are fixed (see the last section).

## Non-goals

- **Deleting an account.** The "former member" case in `backend.md` section 6 stays for later.
- **Downloading a removed member's private files.** The owner requires it later (with the archive export): a link in the removal email that lets the person take their private files without rejoining. Until then the only way back to those files is being invited again. This item must stay on the roadmap.
- **Changing your own role.** Removing yourself is done by leaving (below), not through the members page.
- **Emails about role changes.** The person sees the new role the next time they open the app.

## Anti-goals

- A person removed without their private files being put on the 30-day clock, for example by any path that bypasses our code. That would leave files nobody can see, kept forever.
- The remover learning anything about the removed person's private files, such as their count or their names. The member's audit event and the screens must not reveal it either.
- A returning member finding their own private files gone because the removal trashed them and the return did not restore them.

## Approaches

1. **Our own routes in the identity module (chosen by the owner).** Each action is one `FamilyDb.run` transaction covering the member row, the private files, and the audit event; the email goes out after the commit. Better Auth's `update-member-role` and `remove-member` are closed, so nothing bypasses this. We re-check the role rules ourselves; they are short. The mobile app gets both routes in the OpenAPI spec.
2. **Better Auth's routes plus our after-hooks.** Less code, but the hook runs in a separate transaction. If it fails, the member is gone while their private files stay with no clock and no audit row, which breaks the audit-in-the-same-transaction invariant. Rejected.
3. **A nightly sweep for members who disappeared.** The email and the marking would lag a day, and the erasure date would be harder to state. Rejected.

## The design

### API (`/api/v1`, identity module)

**`POST /family/members/:memberId/role`** with body `{ role }`.
- `role` is exactly one of owner, admin, member, viewer. Anything else is `400 SINGLE_ROLE_REQUIRED`, the existing code.
- Answers `{ id, role }`.

**`DELETE /family/members/:memberId`**.
- Answers `{ removed: true, filesDeleteAt }`, the ISO date when the private files will be erased.
- `filesDeleteAt` goes to the caller as well. It tells them nothing about whether the person had private files.

Both routes:
- need a new permission, taken from Better Auth's `member:update` / `member:delete` statements (owner and admin have them). They go through `@RequirePermission`, so the 2FA rule applies as on every admin route.
- have an `operationId`, schemas in `identity/openapi.ts`, and regenerated client and OpenAPI files.

Rules, checked in the service. A failure is `403 FORBIDDEN` unless noted.
- **A member of another family, or an unknown member id:** `404 NOT_FOUND`.
- **Yourself:** refused, `403 CANNOT_MANAGE_SELF`.
- **Only an owner touches an owner:** an admin cannot change an owner's role or remove an owner.
- **Only an owner grants the owner role.**
- **The family always keeps at least one owner:** demoting or removing the last owner is `409 LAST_OWNER`. Since nobody can act on themselves, this only bites when a second owner is involved, and it guards against races.
- **Unchanged role:** `{ id, role }` with no audit event.

Better Auth's `/organization/update-member-role`, `/organization/remove-member` and `/organization/leave` are refused (`leave` would delete the member row without our code; our own leave route replaces it) in our `organizationHooks` with `403 FORBIDDEN`, so the web and the native app use our routes only. Because these routes never answered with our codes, refusing them is not an API change under `/api/v1`. `organization-hooks.spec.ts` tests that rely on those paths change accordingly.

### Removing a member — one transaction

1. Lock the member row. Check the rules.
2. Move the member's live private assets to the trash:
   - set `deleted_at` = now, `deleted_by` = the remover, and `updated_at`;
   - mark them as removed with their owner by a new column `asset.trashed_with_member boolean not null default false`. A migration adds it, then `pnpm db:types`.

   Private assets the member had already trashed themselves keep their own `deleted_at` and get no mark. They expire on their own clock and are not restored on return.
3. Delete the `member` row.
4. Clear `active_organization_id` on that user's sessions that point to this family. The next request falls back to their first remaining family, or to none.
5. Write the audit event `member.remove` with params `{ role }`. Only the role: no file counts. Each trashed asset also gets its `asset.delete` event, as every move to the trash does, and the nightly purge later writes its usual `tombstone` and `asset.purge` per asset. The invariants hold; privacy is kept where the log is read (see Audit and private assets).

After the commit, mail the removed person (below). A failed send is logged and does not fail the request, since the removal already happened.

Family files stay as they are: owner and author unchanged. Admins and owners can already edit and delete them.

Hidden trash: trashed private assets are visible to their owner only, and the owner is no longer a member, so nobody sees them in any trash. The existing nightly purge deletes them `TRASH_DAYS` (30) after `deleted_at`, the same as any trash item. `filesDeleteAt` = `deleted_at` + 30 days, matching that purge's cut-off.

### Leaving a family — one transaction

**`POST /family/leave`** (any member of the active family, any role; no 2FA, it is not an admin action) answers `{ left: true, filesDeleteAt }`.

- The last owner cannot leave: `409 LAST_OWNER` (they make someone else owner first).
- Otherwise exactly the removal transaction above, with the caller as both actor and member, and the audit event `member.leave` with params `{ role }`.
- After the commit the same email, worded for leaving ("You left the family …"), with the date the private files will be erased and how to get them back (be invited again).
- **`GET /family/leave-preview`** answers `{ privateFiles, filesDeleteAt }` for the caller: how many of their own live private assets would go to the hidden trash. It is about the caller's own files, so it reveals nothing to anyone else; the confirmation shows the count.

### Changing a role — one transaction

Lock the member row, check the rules, update `member.role`, then write the audit event `member.role` with params `{ from, to }`.

The member's assets and visibility do not change. A member made viewer keeps their files. They can no longer upload or delete, as the role says.

### A member who returns

When the same user account becomes a member of the family again (an invitation accepted by any path, including the passkey sign-up), their assets with `trashed_with_member = true` that still exist are restored:
- `deleted_at`, `deleted_by` and the mark are cleared;
- `updated_at` is set;
- each restored asset gets its usual `asset.restore` audit event, with the returning member as actor. There is no member-level "files restored" event.

Placement is the builder's call. Two parts are required:
- the restore runs when the member row is created (for example in the organization plugin's after-add-member / after-accept-invitation hooks, in a family transaction);
- a safety net in the nightly purge: before purging, it restores marked assets whose owner is a member of that family again. A failed hook therefore never costs a returning member their files.

### Email

A new email `memberRemovedEmail` sits next to `invitationEmail` in `identity/auth-emails.ts`, uses the existing layout, and is written in the removed person's `user.locale`. Content:
- you were removed from the family "<family name>";
- you can no longer open its archive;
- your private files there will be erased on <date>, formatted with `Intl` in that locale, date only;
- if this is a mistake, ask an owner or admin to invite you again, and your private files will come back.

The email does not say whether the person has any private files. The remover cannot know, and the text stays correct either way. The en and ru texts go in the email's translation files, like the existing emails.

### Web (`/family/members`, feature `family`)

**Change role:**
- Opens a dialog listing the roles the caller may grant: owner only for owners, using `inviteRoles`. The current role is preselected.
- The dialog has Save and Cancel.
- On success a snack-bar shows "<name> is now <role>" and the list reloads.
- Errors map to texts by code: `LAST_OWNER`, `FORBIDDEN`, `TWO_FACTOR_REQUIRED`, generic.

**Remove from family:**
- Opens a danger confirmation: "Remove <name> from the family?"
- The text says three things:
  - they lose access at once;
  - files they shared stay with the family;
  - their private files are erased in 30 days unless they are invited back, and they get an email about it.
- On success a snack-bar shows "<name> was removed" and the list reloads. There is no Undo; inviting the person again is the way back.

**Throughout:**
- The menu shows only for members `canManage` allows. These rules are unchanged; they already match the server.
- The `family.notImplemented` key and the `notImplemented()` stub go away.
- All texts are in en and ru, with ICU where a count appears.
- The data access calls the generated api-client, not the Better Auth client.

### Settings (`/settings`, feature `settings`)

- The user menu's "Security" item becomes **Settings** (`/settings`, which opens the Appearance tab). Members, Trash and Sign out stay.
- `/settings` has three tabs, each its own route: **Appearance** (`/settings/appearance`), **Security** (`/settings/security`, the existing page, URL kept), **Family** (`/settings/family`).
- **Appearance:** language (English / Русский) and interface size (compact / large). A change applies at once, without a reload (`AppearanceService.setLang` / `setUiSize`), and is saved in the profile, so other devices follow at their next sign-in. Saved through **`PATCH /me/preferences`** `{ locale?, uiSize? }` (`locale` ∈ en, ru; `uiSize` ∈ compact, large; anything else `400 INVALID_REQUEST { field }`), answering the saved values; a failed save puts the switch back and says so.
- **Family:** the active family's name and the caller's role badge, and a danger button "Leave the family «<name>»". It opens a confirmation that uses the leave preview: you lose access at once; files you shared stay with the family; your N private files are erased on <date> unless you are invited back (with N = 0, the line about private files is left out); you get an email about it. The last owner sees, instead of the button, a note that they must first make someone else an owner.
- **After leaving** the app reloads `/me`: if the user has another family it becomes active and the timeline opens; with none, the home page shows "You are not in any family. Ask a family member for an invitation." instead of today's bare "You're signed in".

### Deferred 6b minors fixed here

1. Settings → Security: the sessions list reloads after 2FA is turned on or off.
2. A session with an empty IP shows a dash (or the "unknown" text), not a blank.
3. Resending an invitation keeps the invitation's `uiSize` (and `locale`).
4. `TOTP_ALREADY_ENABLED` gets its own text instead of "unknown error".
5. The backup-codes download no longer revokes its object URL before the browser has started the download.

### Audit and private assets *(my call, from the builder check)*

Per-asset audit events (`asset.delete`, `asset.restore`, `asset.purge`) and tombstones are written for private assets as for any asset; this is already so today when a member deletes their own private files. The privacy rule lives where the log is read: **the future activity-log screen, and any API that lists audit events, never shows an event about a private asset to anyone but that asset's owner.** `backend.md` records this rule now, so the screen is built with it.

### Unchanged

`/organization/delete` (deleting a whole family) stays as it is and is out of scope. The operator scripts do not remove members.

## Constraints

- **Tenancy:** RLS everywhere and `FamilyDb.run` for family work. The `member` and `session` tables are Better Auth tables outside RLS, so the service scopes every query on them by `organization_id` = the caller's family explicitly.
- **Audit:** in the same transaction as the change.
- **Errors:** codes with params only. New codes: `CANNOT_MANAGE_SELF`, `LAST_OWNER`.
- **Preferences:** `PATCH /me/preferences` is the only way the web app changes `locale` and `uiSize`.
- **API:** additive only under `/api/v1`. `oasdiff` must pass.
- **Privacy:** nothing tells the remover or the audit log how many private files a removed member had.

## Docs to update in the same change

- **`backend.md` section 6:** the leaving-member paragraph describes the hidden trash, the mark, the restore, and the email. Also the new routes.
- **`authentication.md`:** the roles table and the checklist name our routes and the closed Better Auth ones.
- **`frontend.md`:** the members page, the Settings page with its tabs, the user menu, the no-family home page.
- **Roadmap:** A6c settled, and the deferred download of a removed member's private files.

## Left to the builder

- The exact placement of the restore hook. The nightly safety net is required.
- Dialog layout and wording, within the content above.
- The name of the new permission check, if Better Auth's `member` statements do not fit `@RequirePermission` directly.
- Test fixtures and helpers.
