# Settings: profile, family tab with members, family name

Date: 2026-12-16. Follows A6c (member lifecycle, PR #22).

## Intent

After A6c the owner found two gaps in Settings:

1. The members page lives apart from Settings → Family. Everything about the family (its name, your role, the members, invitations, leaving) should be on one tab.
2. Nothing about the person or the family can be edited: not the person's name, not a birthday, not the family's name.

## Goals

- **Settings has four tabs:** Profile · Appearance · Security · Family.
- **Profile:** your name and your birthday. Each person edits only themselves.
- **Family:**
  - the family's name, which owners and admins rename in place;
  - your role;
  - the members list, invitations and the member actions that were on `/family/members`;
  - Leave the family at the bottom.
- **Renaming the family** writes an audit event, like every other change to the family.

## Non-goals

- **People in photos** (a birthday for someone without an account, ages on photos). A later step; the owner agreed.
- **Avatar.** The `user.image` column exists, but uploading, cropping and serving a picture is a piece of work of its own (*my call*, to keep this PR small).
- **Changing your email.** It needs re-confirmation; a separate story.
- **The family slug.** It stays as it was when the family was created.

## Anti-goals

- A second way to rename the family that skips the audit event.
- A birthday that someone else can change.

## Approaches

The members page (`feature-family`) and Settings (`feature-settings`) are separate features, and features never import each other.

1. **Tabs at the app level (chosen by the owner).**
   - The tab bar moves out of `feature-settings` into the app.
   - Profile, Appearance and Security load from `feature-settings`, and Family loads from `feature-family`.
   - `feature-settings` keeps what is personal. `feature-family` keeps what is shared: the family's name, your role and Leave move there from Settings.
2. **Merge `feature-family` into `feature-settings`.** Rejected: one large feature mixing personal and family things, which keeps growing as family settings appear (storage, trash, quotas).
3. **Keep them apart and link one from the other.** Rejected: that is what we have now.

## Design

### Routes (web)

- `/settings`:
  - a layout component in `apps/web`, a Material tab nav bar over a router outlet;
  - children `profile`, `appearance` and `security` load from `@swarm-keeper/feature-settings`, and `family` loads from `@swarm-keeper/feature-family`;
  - `/settings` opens `profile`.
- `/family/members` redirects to `/settings/family`, so old links and emails keep working.
- The user menu loses "Members". "Settings" stays.
- The family tab is open to every member, not only owners and admins (*my call*: the family should see who is in it).
  - Anyone can see the members list with names and roles.
  - Invitations and member actions show only with `invitation:create` and `member:update` / `member:delete`, as today.
  - The 2FA note for owners and admins stays where the actions were.

### Profile tab (`feature-settings`)

- **Name:** required, trimmed, 1–100 characters.
- **Birthday:** an optional date. Day, month and year come from a date picker using the interface language. It can be cleared.
- **Save:** one Save button for the form. A snack bar on success; on an error, the error code's text from the root errors file.
- **Who sees the birthday** (*my call*): the family members list shows its day and month next to the name; the year is shown only to the person themselves.

### Family tab (`feature-family`)

- **Top:**
  - the family's name, with an Edit button for owners and admins; it opens a small dialog with one field, 1–100 characters, trimmed;
  - your role.
- **Then:**
  - the members list (with birthdays as above) and its actions, as the members page has them today;
  - pending invitations and Invite, as today.
- **Bottom:** Leave the family, as in A6c: preview, danger dialog, the last owner's note.

### API

- **`PATCH /api/v1/me/profile`** `{ name?, birthday? }` → `Profile { name, birthday }`.
  - `birthday` is `YYYY-MM-DD` or `null`.
  - It must be a real date, no later than today and not before 1900-01-01.
  - Errors: 400 `INVALID_REQUEST { field }`.
  - Updates `user.updated_at`.
  - No audit event: the profile is not archive data.
- **`PATCH /api/v1/family`** `{ name }` → `{ id, name }`.
  - Needs `@RequirePermission('organization', 'update')`; the 2FA rule applies, as on our other owner and admin routes.
  - Errors: 400 `INVALID_REQUEST { field: 'name' }`.
  - Runs in `FamilyDb.run`.
  - An unchanged name writes nothing.
  - Otherwise it writes the audit event `family.rename { from, to }`.
- **Better Auth's `/organization/update`** joins `CLOSED_PATHS` (403 for everyone), so there is no rename without the audit event.
  - Better Auth's `/update-user` stays as it is, since names are not audited.
- **Migration:** `user.birthday date null`, then `pnpm db:types`.
  - Read as text (`YYYY-MM-DD`), never shifted by a time zone, like `taken_at_local`.
- **`GET /me`:**
  - `user` gains `birthday`;
  - the members list (Better Auth's `list-members`, used by the web) needs the birthday, without its year, for others.
  - *My call:* our own `GET /api/v1/family/members` returns `{ id, userId, name, email, role, birthday: 'MM-DD' | null }`. The year is left out for everyone; you see your own year in Profile. The web switches to it.

### i18n

- New keys in `settings` (profile) and `family` (name, edit dialog, rename snack bar), en and ru.
- `shell.members` goes away.
- Dates go through `Intl` and the date picker through Material's date adapter, both following the interface language.

## Tests

- **API:**
  - profile validation: name, a future birthday, 1899, a malformed date, null clears it;
  - rename:
    - an owner or admin may, a member may not;
    - the audit event is written;
    - an unchanged name writes nothing;
    - `/organization/update` is closed;
  - members list: birthday without the year.
- **Web:**
  - the profile form;
  - the rename dialog, which only owners and admins see;
  - the family tab for a viewer (list, no actions);
  - the settings layout's tabs;
  - the `/family/members` redirect;
  - the menu without Members.
- **e2e:**
  - edit your name and birthday, and see them after a reload;
  - the owner renames the family, and the header or family tab shows the new name;
  - the existing members e2e moves to `/settings/family`.

## Docs

- `frontend.md`: the routes table, the menu, the settings and family sections.
- `backend.md`: the routes and `family.rename`.
- `authentication.md`: `/organization/update` is closed.
- The roadmap gets a line for this step.

## Left to the builder

The layout component's name and file, how the date picker is wired (Material's date adapter, with the locale taken from the interface language), and the snack-bar and dialog copy, in the tone of the existing texts.
