# People's Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One list of people per family with names, dates, contacts and a note; every member has a card linked to their account; People is a section of its own; the birthday leaves `user`.

**Architecture:** `person` gains the card's fields and `user_id`; contacts are rows of a new RLS table, `person_contact`. A new API module `people` (taken out of `documents`) reads and writes cards. Giving a member their card is identity's work (`member-card.ts`, beside `member-files.ts`), because `people` already imports `identity`. On the web the pages live in `feature-people`; the people client that three features share moves to `web-core`.

**Tech Stack:** NestJS, Kysely, PostgreSQL 18, Better Auth 1.7.27; Angular 22 (signals, zoneless, Signal Forms), Angular Material, Transloco; Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-26-people-cards-design.md`

## Global Constraints

- Limits: shown name 1–200, unique per family in any case; surname, first name, middle name, surname at birth up to 100; note up to 5000; up to 30 contacts; own label up to 50; phone up to 50 with at least 3 digits; messenger up to 200; address up to 500; links `http`/`https` only. Texts are trimmed; an empty optional text is stored as null.
- A partial date is `1921`, `1921-03`, `1921-03-12` or `--03-12` (birth only), a real date from the year 1000 to today. "Today" allows tomorrow in UTC, as `parseDate` in `document-input.ts` does.
- Errors are `{ code, params }`. State changes write an `audit_event` in the same transaction. Contact values and notes never go into audit params or logs.
- Every write to a card or its contacts bumps `person.updated_at`.
- Archive tables are reached only inside `FamilyDb.run`. Migrations import nothing from `src`.
- After a migration `pnpm db:migrate && pnpm db:types`; after a route change `pnpm openapi && pnpm api-client:build`. Commit the generated files.
- No literal text in templates; every key in `en.json` and `ru.json`. Tokens only: no raw colors or px, no `::ng-deep`, `!important`, `.mat-mdc-*`. Nothing speaks of the family seeing something while `AuthService.personal()` is true.
- Features never import each other. `layer:ui` imports only `web-ui` and shared libraries: the language comes in as an input.
- Never two API test runs at once; e2e and API builds do not run together; nothing in `libs/web` or `apps/web` is edited while e2e runs.
- UI is verified in the browser at 1440 and 375 before the work is called done.

## Review Focus

1. **A newcomer opens the app on two devices at once**, and their card is missing: they get one card, and neither request fails. → Task 3.
2. **A search made of `%`, `_`, spaces or a lone `+7`:** taken literally or as no search, never "everything" by a wildcard and never an error. → Task 2.
3. **An added contact row left empty:** dropped on Save, not an error in the way. → Task 7.
4. **A link to a card that is deleted or belongs to another family** (the family was switched): the page says the card is gone and leads to People. → Task 6.
5. **An owner or admin without the required 2FA:** Change account, Delete and Invite are refused by the server, so the card does not offer them. → Task 6.

## Files

| File | Responsibility |
| --- | --- |
| `apps/api/migrations/<ts>_person_cards.ts` | Card fields, `person.user_id`, `person_contact`, `invitation.person_id` |
| `apps/api/migrations/<ts>_birthday_to_cards.ts` | Cards for existing members, `user.birthday` dropped |
| `apps/api/src/modules/people/partial-date.ts` | Parsing and comparing partial dates |
| `apps/api/src/modules/people/card-input.ts` | Request bodies → checked values |
| `apps/api/src/modules/people/people-search.ts` | The `q` condition |
| `apps/api/src/modules/people/people.{service,controller,module}.ts`, `openapi.ts`, `index.ts`, `testing.ts` | Cards |
| `apps/api/src/modules/identity/member-card.ts` | Every member has a card |
| `libs/web/core/src/people/people-api.ts` | The people client, shared by people, documents, family |
| `libs/web/features/people/src/ui/` | `person-avatar`, `person-names`, `partial-date`, `partial-date-input`, `contact-rows`, dialogs |
| `libs/web/features/people/src/feature/` | `people.page`, `card.page`, `card-form.page`, `account.dialog`, routes |

---

### Task 1: Cards on the server

**Files:**
- Create: the migration (`pnpm db:new person_cards`); `apps/api/src/modules/people/` (all but `people-search.ts`), with `partial-date.spec.ts`, `cards.spec.ts`
- Move: `documents/people.{controller,service,spec}.ts` → `people/`
- Modify: `documents/{documents.module,openapi,document-input}.ts`, `documents/testing.ts` (imports `PeopleModule`), `apps/api/src/{app.module,index}.ts`, `openapi/openapi.ts`, `assets/archive-tables.spec.ts` (add `person_contact`), generated files

**Interfaces — Produces:**

```ts
// partial-date.ts
export function parsePartialDate(value: unknown, o: { yearless: boolean; now?: Date }): string | null; // null = not a date
export function endsBefore(death: string, birth: string): boolean; // compares the common parts; false if not comparable

// card-input.ts
export type ContactKind = 'phone' | 'email' | 'messenger' | 'address' | 'link';
export type ContactType = 'mobile' | 'home' | 'work';
export interface Contact { kind: ContactKind; value: string; type: ContactType | null; label: string | null }
export interface CardInput {
  name?: string; surname?: string | null; firstName?: string | null; middleName?: string | null;
  birthSurname?: string | null; birthDate?: string | null; deathDate?: string | null;
  note?: string | null; contacts?: Contact[]; version?: string;
}
export function parseNewCard(body: unknown): CardInput & { name: string };
export function parseCardPatch(body: unknown): CardInput; // at least one field; `contacts` needs `version`

// people.service.ts
export interface PersonSummary {
  id: string; name: string; surname: string | null; firstName: string | null; middleName: string | null;
  birthDate: string | null; deathDate: string | null; documentCount: number;
  userId: string | null; // the linked account, only while it is a current member
}
export interface PersonCard extends PersonSummary {
  birthSurname: string | null; note: string | null; contacts: Contact[]; version: string;
  account: { userId: string; name: string; role: string } | null; // a current member's
}
```

- Service: `list(ctx)`, `card(ctx, id)`, `create(ctx, input)`, `update(ctx, id, input)`, `delete(ctx, id)`.
- Routes: `GET /people` (`listPeople`), `GET /people/:id` (`getPerson`, `asset:read`), `POST /people` (`createPerson`) and `PATCH /people/:id` (`updatePerson`, was `renamePerson`) answer `PersonCard`; `DELETE` stays.
- Schemas in `people/openapi.ts` as `PEOPLE_SCHEMAS`: `Person` (the summary), `PersonList`, `PersonCard`, `PersonContact`, `NewPersonInput`, `PersonInput`.

- [ ] **Step 1: Migration.** `person`: `surname`, `first_name`, `middle_name`, `birth_surname`, `birth_date`, `death_date`, `note` as nullable `text`; `user_id uuid` → `user.id` `on delete set null`; unique `person_family_user_key (family_id, user_id)`. Check constraints on the shapes: birth `^(\d{4}(-\d{2}(-\d{2})?)?|--\d{2}-\d{2})$`, death the same without the last form. `person_contact`: `id uuid` (`uuidv7()`), `family_id`, `person_id` (cascade), `position int`, `kind`, `type`, `label`, `value`, checks on `kind` and `type` and that `type` and `label` are not both set, unique `(person_id, position)`; then `enable_family_rls('person_contact')`. `invitation.person_id uuid` → `person.id` `on delete set null`. `down` undoes it. Run `pnpm db:migrate && pnpm db:migrate:down && pnpm db:migrate && pnpm db:types`. Expected: no errors; `schema.ts` gains `PersonContact` and the columns.

- [ ] **Step 2: Failing unit tests**, `partial-date.spec.ts`, with `now = 2026-12-26T12:00Z`:
  - returned as is: `1000`, `1921`, `1921-03`, `2024-02-29`, `--02-29`, `2026-12-27`;
  - null: `999`, `0999`, `1921-13`, `1921-02-29`, `--02-30`, `--13-01`, `2026-12-28`, `2027`, `2027-01`, `12.03.1921`, `''`, `1921`+space, `1921` as a number, and `--03-12` with `yearless: false`;
  - `endsBefore`: `('1944','1945')` true, `('1944','1944-05')` false, `('1944-04','1944-05-01')` true, `('1944','--05-01')` false.

- [ ] **Step 3: Failing API tests**, `cards.spec.ts`, with `documentKit` and `startDocumentsApp`:
  - `a card with everything comes back as it was saved`: all fields, one contact of each kind, a `type` on one and a `label` on another, in the given order; a viewer reads the same.
  - `the name alone is enough`: the rest is null, `contacts` is `[]`.
  - `a patch changes only what it names`: patch `{ surname }`, everything else and the contacts are unchanged; `{ surname: '  ' }` clears it.
  - `bad input names its field`, each `400 INVALID_REQUEST { field }`: phone `12` → `contacts.0.value`; email `x` → `contacts.0.value`; links `javascript:alert(1)`, `data:text/html,x`, `example.com` → `contacts.0.value`; kind `fax` → `contacts.0.kind`; type with label → `contacts.0.label`; 31 contacts → `contacts`; death before birth → `deathDate`; a 101-character surname → `surname`; a 5001-character note → `note`; `{}` → `body`; contacts without a version → `version`.
  - `death is checked against the saved birth`: a card born `1950`, patch `{ deathDate: '1949' }` → 400 `deathDate`.
  - `two saves at once: the second is refused and nothing is lost`: two patches of contacts with the same version → 200 and `409 PERSON_CHANGED { id }`; the first one's phone is there. The version of the 200 works for the next patch.
  - `audit names the fields, never the values`: a patch of surname and contacts → one `person.update { fields: ['surname', 'contacts'] }`; the rows' JSON has no digits of the phone; a patch that changes nothing writes no event and keeps the version; a rename still writes `person.rename { from, to }`, and with another field changed both events are written.
  - `another family's card is not found`: `GET`, `PATCH`, `DELETE` → `404 PERSON_NOT_FOUND`.
  - `deleting a person deletes their contacts`.
  - `a taken name creates nothing`: `POST` with contacts and a taken name → `409 PERSON_NAME_TAKEN`; no contact rows.

- [ ] **Step 4: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/people src/modules/documents`. Expected: the new ones FAIL.

- [ ] **Step 5: Implement.** `version` is an opaque string, `to_char(updated_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS')`; an update sets `updated_at = clock_timestamp()`. A given version is compared after the row is locked. Contacts are replaced as a whole when they differ. `parseText` moves nowhere: `people` keeps its own small text helpers. `rename` and its route go; the name conflict handling (`unlessTaken`) stays.

- [ ] **Step 6: Run** the same command, then `pnpm openapi && pnpm api-client:build` and `pnpm --filter @swarm-keeper/api test`. Expected: PASS.
- [ ] **Step 7:** `pnpm typecheck && pnpm lint`. Expected: exit 0 (the web's `Person` type only grew).
- [ ] **Step 8: Commit** `feat(api): a person's card with names, dates and contacts`.

---

### Task 2: Finding people

**Files:** Create `people/people-search.ts`, `people/people-search.spec.ts`. Modify `people.{controller,service}.ts`, generated files.

**Interfaces — Produces:** `matches(q: string): RawBuilder<boolean> | null` (null: nothing to search by); `list(ctx, q: string | null)`; `GET /people?q=` up to 100 characters, else `400 INVALID_REQUEST { field: 'q' }`.

- [ ] **Step 1: Failing tests.** One family: «Бабушка Валя» (Петрова Валентина Сергеевна, born Смирнова, phone `+7 (916) 123-45-67`), «Семён врач» (phone `8 495 765-43-21`, own label «поликлиника», email `doctor_s@example.com`), «Иван Петров (1921)».
  - finds Валя: `валя`, `ПЕТРОВА валентина`, `смирнова`, `89161234567`, `8916`, `+7 916 123`, `916 123 45`, `1234567`;
  - finds the doctor: `семен`, `поликлиника`, `doctor_s`, `врач 495`, `+74957654321`;
  - `1921` finds Иван by his name;
  - finds nobody: `валя врач`, `%`, `_`, `doctorXs`, `9169999999`;
  - `''`, spaces → everyone; `+7` → only Валя, whose phone is written with it;
  - another family's people never appear.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run people-search`. Expected: FAIL.
- [ ] **Step 3: Implement.** Words are split by whitespace. A word matches when the lower-cased text of the names, contact values and own labels (`ё` as `е`) contains it, with `\`, `%`, `_` escaped, or when it has at least 3 digits, only phone characters, and a phone's digits contain them. The person matches when every word does, or when the whole of `q` is one phone by the same rule. Query digits are tried as they are and, when they start with `7` or `8` and have at least 4, without the first one.
- [ ] **Step 4: Run.** Expected: PASS. Regenerate openapi and the client.
- [ ] **Step 5: Commit** `feat(api): find people by name, contact and phone`.

---

### Task 3: Every member has a card

**Files:**
- Create: `apps/api/src/modules/identity/member-card.ts`, `member-card.spec.ts`
- Modify: `identity/{create-auth,invite-only,seed-owner,me.controller,members.service,openapi,index}.ts`, `people/people.{controller,service}.ts`, `people/cards.spec.ts`, `identity/{me.controller,members}.spec.ts`, `libs/web/core/src/auth/auth.service.ts` and the `MeResponse` fixtures (`personId: null`), generated files

**Interfaces — Produces:**
- `ensureCard(db: Database, familyId: string, userId: string): Promise<string | null>`: the id of the member's card, made or linked if missing; null when they are not a member or it failed. Never rejects; a failure is logged with `Logger('Members')`, without names.
- `invitation.personId`: an additional field of Better Auth's invitation (`type: 'string', required: false, fieldName: 'person_id'`).
- `GET /me` gains the required `personId: string | null`; `GET /family/members` rows gain the required `personId: string | null`.
- `409 PERSON_IS_MEMBER { id }` on `DELETE /people/:id`. Inviting for a card that is not free: `400`, Better Auth's shape, code `PERSON_NOT_FREE`.

- [ ] **Step 1: Failing tests** in `member-card.spec.ts`. Joining helpers as in `newcomers.spec.ts`.
  - for each of a password, a passkey and an existing account: `joins with the card chosen` (it gets their `user_id`, keeps its name, no other card appears) and `joins without one` (a new card with the account's name);
  - `seedOwner gives the first owner a card`;
  - `a taken name gets a number`: «Валентина» exists → «Валентина (2)», and with that one taken «Валентина (3)»; neither existing card is linked;
  - `a chosen card deleted, or taken by another member, before joining`: a new card;
  - `two invitations for one card`: the first to join gets it, the second gets a new one;
  - `a failure keeps nobody out and is repaired`: `ensureCard` with a destroyed `Database` resolves to null; a member without a card gets one from `GET /me`, and `personId` is its id;
  - `two requests at once make one card`: `Promise.all` of five `GET /me` → all 200, the same `personId`, one row;
  - `leaving and coming back`: after leaving, `userId` and `account` on the card are null; back by an invitation that names another card, they have their old card and the other stays free; if the old one was given to somebody else meanwhile, the invitation's card is used;
  - `in two families there are two cards`, and editing one does not change the other;
  - `an invitation cannot name another family's card, a member's card or a malformed id` → 400 `PERSON_NOT_FREE`, no invitation row;
  - `the invitation page's answer does not carry the card`.
- [ ] **Step 2: Failing tests** in `cards.spec.ts`: `a viewer edits their own card and no other` (200 and `403 FORBIDDEN`); `a viewer cannot add a person`; `a current member's card cannot be deleted` (409), and after they leave it can.
- [ ] **Step 3: Run** `pnpm --filter @swarm-keeper/api exec vitest run member-card cards me.controller members`. Expected: FAIL.
- [ ] **Step 4: Implement.** `ensureCard` first reads the card without a lock. If there is none, in one `FamilyDb.run`:
  1. lock the caller's `member` row `for update` (none → null) and look again;
  2. take `person_id` of the family's latest `accepted` invitation to the user's email (`lower(email)`, `created_at desc`); if that card's `user_id` is null or not a current member's, link it: audit `person.account { from: null, to: userId }`;
  3. otherwise insert a card named after the account (trimmed; if empty, the email's part before `@`) with `on conflict do nothing`, adding ` (2)`, ` (3)`… until a row is returned: audit `person.create`.

  Looking the invitation up this way serves all the ways to join and the repair alike. Call it next to `noteJoin` in `afterAcceptInvitation` and at the end of `user.create.after` (there for the new user's only membership), at the end of `seedOwner`, and in `GET /me` for the active family. The check when inviting goes into the plugin's `organizationHooks.beforeCreateInvitation`; Better Auth skips it on `resend`, which is safe because step 2 checks again.

  `PATCH /people/:id` is guarded by `asset:read`; the service then requires `asset:create` (`memberCan`) or the caller's own card. `delete` locks the person row before it checks membership.
- [ ] **Step 5: Run** the same, regenerate openapi and the client, run the whole API suite and `pnpm typecheck`. Expected: PASS. Update the exact `/me` and members objects in the existing specs.
- [ ] **Step 6: Commit** `feat(api): every member has a card, chosen in the invitation or made on joining`.

---

### Task 4: Correcting a card's account

**Files:** Modify `people/people.{controller,service}.ts`, `people/openapi.ts`, generated files. Create `people/account.spec.ts`.

**Interfaces — Produces:** `PUT /api/v1/people/:id/account` `{ userId }`, `operationId: 'setPersonAccount'`, `@RequirePermission('member', 'update')` → `PersonCard`; `404 PERSON_NOT_FOUND { id }`, `404 NOT_FOUND { id }` for a user who is not a member, `400 INVALID_REQUEST { field: 'userId' }`.

- [ ] **Step 1: Failing tests:**
  - `a free card takes the account; the member's former card is left free and can be deleted`;
  - `two members swap cards`: A's account put on B's card → B's account is on A's former card;
  - `the same account again changes nothing`: no audit event, the same version;
  - `a member and a viewer get 403`, `an admin with a password and no 2FA gets TWO_FACTOR_REQUIRED`;
  - `a former member's or a stranger's id is 404`;
  - `two opposite swaps at once` leave each member with exactly one card, and both requests answer 200;
  - each card whose link changed has one `person.account { from, to }` event with user ids, and a new version.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run people/account`. Expected: FAIL with 404s.
- [ ] **Step 3: Implement** in one transaction: lock the family's `member` rows of both users and then the cards, each by id; clear the target's `user_id`, move the former holder (if a current member) to the member's old card, then set the target.
- [ ] **Step 4: Run.** Expected: PASS. Regenerate, whole API suite PASS.
- [ ] **Step 5: Commit** `feat(api): an owner or admin corrects whose card it is`.

---

### Task 5: The People section

**Files:**
- Create: `libs/web/core/src/people/people-api.ts` and spec; in `feature-people`: `ui/{person-avatar,person-names}.ts` with specs, `feature/{people.page.ts,html,scss,spec.ts,people.routes.ts,testing.ts}`, `data-access/errors.ts`; `apps/web/src/i18n/people/{en,ru}.json`
- Modify: `libs/web/core/src/index.ts`, `feature-people/package.json` (dependencies as in `feature-documents`), `apps/web/src/app/{app.routes,app.routes.spec}.ts`, `apps/web/src/app/shell/{shell.ts,shell.html,shell.spec.ts}`, `apps/web/src/i18n/{en,ru}.json`, `feature-documents` (its People page, dialog, route, `people-api.ts` and `documents.people` keys go; `DocumentsPage` takes `?person=`)

**Interfaces — Produces:**
- `web-core`: `PeopleApi { list(q?: string), card(id), create(input), update(id, input), remove(id), setAccount(id, userId) }`, `peopleResource(q?: () => string)`.
- `sk-person-avatar`: inputs `personId`, `name`. `initialsOf(name): string` (one or two letters of the first two words that start with a letter); `backgroundOf(id): 0 | 1 | 2`, stable, per `PersonChip/README.md`.
- `fullName(p, lang)`: ru «surname first middle», en "first middle surname", empty parts left out. `lifeYears(birth, death)`: `1948`, `1921 – 1944`, `… – 1944`, or `''`.
- `PEOPLE_ROUTES` from `@swarm-keeper/feature-people`: `''`; Tasks 6 and 7 add `:id`, `new`, `:id/edit`.
- Hooks: `nav-people`, `people-search`, `person-add-card`, `person-row`, `people-empty`, `people-nothing`.

- [ ] **Step 1: Failing tests.** The two `ui` files by the values above, with `--03-12` giving no year. `people.page.spec.ts`: a row shows the shown name, the full name and years, and links to `/people/:id`; a second line equal to the shown name is not repeated; typing waits 300 ms and asks with `q`; an older answer never replaces a newer one; empty list and nothing found are told apart; a load error offers Try again; Add person is absent for a viewer. `shell.spec.ts`: `navSection('/people')` and `'/people/x'` are `'people'`, `/documents` is not lit there. `documents.page.spec.ts`: `?person=<id>` opens filtered by them.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/web test`. Expected: the new ones FAIL.
- [ ] **Step 3: Implement.** The page is a list of links in the 48rem column. The search text is kept in the address (`?q=`), so Back from a card returns to it. The People page no longer claims the header's Upload for documents. Header order: Photos, Albums, Documents, People.
- [ ] **Step 4: Run** the same, `pnpm typecheck`, `pnpm lint`. Expected: PASS.
- [ ] **Step 5: In the browser** at 1440 and 375, en and ru, compact and large: the header with four sections has no horizontal scroll and no clipped word; the list with one and with many people.
- [ ] **Step 6: Commit** `feat(web): People is a section with search`.

---

### Task 6: A card's page

**Files:** Create in `feature-people`: `ui/partial-date.ts` and spec, `ui/confirm-person-delete.dialog.*` (moved from documents), `feature/card.page.*`, `feature/account.dialog.*`, specs. Modify routes, i18n, `libs/web/ui/icons.json` if an icon is missing (`pnpm icons:build`).

**Interfaces — Produces:** `formatPartialDate(value, lang)`: ru `1921`, `март 1921 г.`, `12 марта 1921 г.`, `12 марта`; en `1921`, `March 1921`, `March 12, 1921`, `March 12` (`Intl`, UTC). `AccountDialog` with data `{ card: PersonCard }`, closing with the new card or undefined; its members come from `GET /api/v1/family/members`. Hooks: `card-name`, `card-edit`, `card-menu`, `card-delete`, `card-invite`, `card-account`, `card-account-change`, `card-documents`, `card-contact`, `card-empty`, `card-gone`.

- [ ] **Step 1: Failing tests:**
  - only filled fields are in the DOM; contacts keep their order; a ready-made label is translated and one's own is as typed; without a label the kind's name stands there;
  - a phone's `href` is `tel:+79161234567` for `+7 (916) 123-45-67` and `tel:89161234567` for `8 916 123-45-67`; an email's is `mailto:`; a link has `target="_blank"` and `rel="noopener noreferrer"`; a messenger and an address are text, the address with its line breaks;
  - Documents leads to `/documents?person=<id>` and is absent at 0;
  - Edit: for `asset:create`, and for a viewer on their own card only;
  - Delete: for `asset:manage`, absent on a current member's card; it confirms with the number of documents and says that the contacts go too, then goes to `/people`;
  - Change account: for `member:update`; Invite: for `invitation:create` on a card without an account, leads to `/settings/family?invite=<id>`; with `twoFactorRequired` Change, Delete and Invite are absent;
  - the account dialog warns before a swap: "{a} and {b} will exchange cards", and before taking a member's former card: it "will be left without an account";
  - 404 shows `card-gone` with a link to `/people`; another error offers Try again;
  - an almost empty card (nothing but the name and the account) shows `card-empty` only to those who may edit.
- [ ] **Step 2: Run** the web tests. Expected: FAIL.
- [ ] **Step 3: Implement** as a definition list; on a phone the label stands above its value. Long values wrap anywhere.
- [ ] **Step 4: Run**, then typecheck and lint. Expected: PASS. **Step 5: Commit** `feat(web): a person's card`.

---

### Task 7: Adding and editing a card

**Files:** Create in `feature-people`: `ui/partial-date-input.*`, `ui/contact-rows.*`, `ui/leave-form.dialog.*`, `feature/card-form.page.*`, specs. Modify routes (`new` and `:id/edit` before `:id`), i18n.

**Interfaces — Produces:** `sk-partial-date-input`: a Signal Forms custom control over `string | null`, input `yearless: boolean`; day (number), month (select, first option "—"), year (number). `sk-contact-rows`: `model<ContactDraft[]>`, `ContactDraft = { kind, value, label: ContactType | string }`, input `errors: Record<number, string>`. Hooks: `form-name`, `form-surname`, `form-first-name`, `form-middle-name`, `form-birth-surname`, `form-birth`, `form-death`, `form-note`, `contact-add`, `contact-row`, `contact-value`, `contact-label`, `contact-up`, `contact-down`, `contact-remove`, `form-save`, `form-cancel`, `form-changed`, `form-reload`.

- [ ] **Step 1: Failing tests:**
  - the date control: 12 + March + 1921 → `1921-03-12`; March + 1921 → `1921-03`; 1921 → `1921`; 12 + March → `--03-12`; empty → null; a day without a month, 31 February, a future date, and no year where one is needed each show an error and block Save;
  - an existing card opens filled in; Save is disabled until something changes and sends only the changed fields, with `version`;
  - an empty contact row is dropped; a bad phone, email or link shows its error at the row; a server's `contacts.2.value` lands on the row it was, counting the dropped ones;
  - "Mobile", "Home", "Work" typed or picked in either language go as `type`, anything else as `label`;
  - rows move up and down from the keyboard, the focus stays on the moved row; Add is gone at 30;
  - `PERSON_NAME_TAKEN` shows at the name with a link to that person;
  - `PERSON_CHANGED` shows `form-changed`, what was typed stays, Save is disabled; `form-reload` loads the latest version in its place;
  - leaving with changes asks (a `canDeactivate` guard, and `beforeunload`); without changes, or after Save, it does not;
  - `/people/new` creates and goes to the card, replacing the form in history; a viewer who opens it, or another's `edit`, is sent to `/people`.
- [ ] **Step 2: Run** the web tests. Expected: FAIL.
- [ ] **Step 3: Implement.** One Save. The label field is an autocomplete with the three ready-made labels in the interface's language. The messenger's label has the hint "Telegram, WhatsApp…". A new card starts with the shown name focused and its hint.

| Key (`people.`) | en | ru |
| --- | --- | --- |
| `form.name` | Name | Как показывать |
| `form.nameHint` | What the family calls them: Grandma Valya | Как зовут в семье: Бабушка Валя |
| `form.birthSurname` | Surname at birth | Фамилия при рождении |
| `form.changed` | Somebody has changed this card. Your changes are not saved yet. | Эту карточку уже изменил кто-то другой. Ваши изменения пока не сохранены. |
| `form.reload` | Load the latest version | Загрузить новую версию |
| `form.leave` | Leave without saving? | Уйти без сохранения? |
| `card.gone` | This card is gone. | Этой карточки больше нет. |

- [ ] **Step 4: Run**, then typecheck and lint. Expected: PASS. **Step 5: Commit** `feat(web): add and edit a person's card`.

---

### Task 8: Inviting with a card, My card, and the birthday moves

**Files:**
- Create: the migration (`pnpm db:new birthday_to_cards`)
- Modify: `apps/api/src/database/migrations.spec.ts`; `identity/{me.controller,members.service,members.controller,openapi}.ts` and specs; `apps/api/oasdiff-ignore.txt`; `libs/web/core/src/auth/{auth.service,auth-client,testing}.ts` and specs; `feature-family` (`invite.dialog.*`, `family.page.*`, `testing.ts`); `feature-settings` (`profile.page.*`, `testing.ts`); `feature-auth/src/feature/testing.ts`; i18n of family and settings; generated files

**Interfaces — Produces:** `AuthService.invite({ email, role, locale, personId?: string })`; `InvitationRow.personId?: string | null`; `/me` and `/family/members` without `birthday`; `PATCH /me/profile` takes and answers `{ name }`. Hooks: `invite-person`, `my-card`, `member-card`.

- [ ] **Step 1: Failing migration test** in `migrations.spec.ts`, rolled back like the archive export's and run as a plain owner held back by RLS. Before `up`: a member with a birthday in two families, one without, two accounts named alike in one family, a card with the second's name. After: each member has exactly one card in each family, `birth_date` is the full `YYYY-MM-DD` or null, names are numbered as in Task 3, `user.birthday` is gone. After `down`: the full dates are back in `user.birthday`, partial ones and dates before 1900 are not, and cards stay.
- [ ] **Step 2: Failing API tests:** `/me` and the members list have no `birthday`; `PATCH /me/profile { birthday }` alone → `400 INVALID_REQUEST { field: 'body' }`.
- [ ] **Step 3: Failing web tests:**
  - invite dialog: "Whose card is this?" lists only people whose `userId` is null, with "Make a new card" first and chosen; the choice is sent as `personId`, no choice sends none; `?invite=<id>` opens the dialog with that card, once, and leaves the address clean; the list failing to load does not stop an invitation; `PERSON_NOT_FREE` has its text and the list is read again;
  - `resendInvitation` keeps `personId`, both for a valid and for an expired invitation (Better Auth rewrites the row from the input);
  - Family tab: a member's name links to `/people/<personId>`, plain text when null; no birthday;
  - Profile: only the name; `my-card` links to `/people/<personId>`, absent when null.
- [ ] **Step 4: Run** both suites (one after the other). Expected: FAIL.
- [ ] **Step 5: Implement.** The migration lifts and restores forced RLS on `person` around the copy, as `archive_export`'s `down` does. In `oasdiff-ignore.txt` the entries get the reason: nothing is deployed and there are no other clients. Take their exact text from the failing command, with `git show main:apps/api/openapi.json` as the base:

```
docker run --rm -v "$BASE_DIR:/base" -v "$PWD/apps/api:/head" tufin/oasdiff:v1.45.0 \
  breaking /base/base.json /head/openapi.json --fail-on ERR --err-ignore /head/oasdiff-ignore.txt
```

| Key | en | ru |
| --- | --- | --- |
| `family.dialog.person` | Whose card is this? | Чья это карточка? |
| `family.dialog.personNew` | Make a new card | Создать новую карточку |
| `family.errors.PERSON_NOT_FREE` | That card is already taken. Pick again | Эта карточка уже занята. Выберите ещё раз |
| `settings.profile.myCard` | My card | Моя карточка |

- [ ] **Step 6: Run** `pnpm db:migrate && pnpm db:types && pnpm openapi && pnpm api-client:build`, the command above (exit 0), both suites, `pnpm typecheck && pnpm lint`. Expected: PASS; `grep -rin birthday apps/*/src libs --include="*.ts" --include="*.html" --include="*.json"` finds nothing but comments that do not concern `user`.
- [ ] **Step 7: Commit** `feat: invite with a card; the birthday lives on it`.

---

### Task 9: End to end, documents, the browser

**Files:** Create `apps/web-e2e/tests/people.spec.ts`. Modify `apps/web-e2e/tests/{documents,settings-profile,screen-density}.spec.ts`, `support/api.ts` (`invite` takes `personId`), `docs/architecture/{backend,authentication,frontend,i18n}.md`, `docs/design/README.md`, `docs/design/components/PersonChip/README.md`, the roadmap.

- [ ] **Step 1: Older scenarios.** `settings-profile`: the name survives a reload, and My card opens the person's card. `screen-density`: the check that a two-line hint does not run into what follows moves from the birthday to the role's hint in the invitation dialog. `documents`: People is opened from the header, and the person's card leads back to the document.
- [ ] **Step 2: New scenarios**, en and ru, names tagged per run:
  - `a person with contacts is found by phone`: add with a surname, a year of birth, a phone, an email and an address; the card shows them; search by the phone written with `8` and without separators; edit one contact; reload;
  - `grandma gets her own card`: the owner opens a card without an account, Invite, the dialog has the card chosen; she joins with a password; My card is that card with the phone the family wrote, and no second card has her name;
  - `a viewer edits their own card only`: their own has Edit and saves; another's has none;
  - `two people edit one card`: the second to save sees `form-changed`, keeps the text, loads the latest version and finds the first one's phone.
- [ ] **Step 3: Run** `env -u PORT -u HOST pnpm e2e`. Expected: all pass.
- [ ] **Step 4: Documents**, as the spec lists them: tables, routes, version and partial dates in `backend.md`; rights, joining, the swap and the invitation's card in `authentication.md`; the section, routes, the shared client in `web-core` and Profile and Family in `frontend.md`; "card" and "contact" in the glossary; A13 settled in the roadmap, with what is left for later kept.
- [ ] **Step 5: In the browser**, every state of the spec's list at 1440 and 375, light and dark, compact and large, en and ru: the list empty, with nothing found and long; a full, an empty and a long card (a 200-character name, an unbroken 250-character email); the form with errors and with 30 contacts, its selects and autocompletes open; the account and delete dialogs; the invitation dialog; Profile; Family; the header. Look at each screenshot; fix and repeat.
- [ ] **Step 6: Everything:** `pnpm typecheck && pnpm test && pnpm build && pnpm lint`. Expected: exit 0.
- [ ] **Step 7: Commit** `test(web): people's cards end to end` and `docs: people's cards (A13)`.
