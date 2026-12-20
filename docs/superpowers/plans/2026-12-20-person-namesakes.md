# Namesakes (unique person names) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A family can never have two people with the same name (any case): the server refuses with `409 PERSON_NAME_TAKEN { id }`, the People page says so under the field, and adding from a document picks the existing person.

**Architecture:** A unique index on `person (family_id, lower(name))` is the rule; `PeopleService.create`/`rename` turn its violation into the 409, looking up the holder in a fresh transaction. The web side pre-checks against the loaded list and handles the code where it can race.

**Tech Stack:** Kysely migrations, NestJS, Vitest + supertest (API), Angular 22 + Material + Transloco, Vitest (web).

**Spec:** `docs/superpowers/specs/2026-12-20-person-namesakes-design.md`

## Global Constraints

- Error body: `{ code: 'PERSON_NAME_TAKEN', params: { id } }`, HTTP 409, `id` = the person who holds the name. No audit event on refusal.
- Case-insensitive comparison is Postgres's `lower()` (never JS's) on the server; the web pre-check may use `toLowerCase()`, the server stays the authority.
- A case-only rename of the same person is allowed.
- No merge, no new field beside the name.
- Copy (exact): en `"That name is taken. Add what tells them apart, such as the patronymic or a year"`, ru `"Такое имя уже есть. Добавьте, чем они отличаются: отчество или год"`, key `documents.errors.PERSON_NAME_TAKEN`.
- Templates hold no literal text; no `::ng-deep`, `!important`, `.mat-mdc-*` overrides.

## Review Focus

- Two members rename/create into the same name at once: exactly one wins, the other gets the 409 (not a 500). → Task 1 concurrent test.
- The holder is deleted between the violation and the lookup: the request must not answer 500 or a 409 without `id`; retry the write once. → Task 1 (code path; covered by review, not a test).
- `İ`/`ß`-style letters where JS and Postgres lowercase differently: the web pre-check may miss, the server must still refuse and the page must show the message under the field. → Task 2 "server refusal" test.
- Same name in another family is fine. → Task 1 test.
- Renaming a person to their own name in another case (`мария` → `Мария`) is not refused, neither by the server nor by the page pre-check. → Tasks 1 and 2 tests.

---

### Task 1: API refuses a taken name

**Files:**
- Create: `apps/api/migrations/<timestamp>_person_name_unique.ts` (via `pnpm db:new person_name_unique`)
- Modify: `apps/api/src/modules/documents/people.service.ts`, `apps/api/src/modules/documents/people.controller.ts`
- Modify (generated): `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`
- Modify: `docs/architecture/backend.md` (the `person` row at line ~82, the `/people` bullet at line ~199)
- Test: `apps/api/src/modules/documents/people.spec.ts`

**Interfaces:**
- Produces: `POST /api/v1/people` and `PATCH /api/v1/people/:id` may answer `409 { code: 'PERSON_NAME_TAKEN', params: { id: string } }`.

- [ ] **Step 1: Write the failing tests** in `people.spec.ts`, `describe('people')`, using the file's `newFamily`, `person`, `audit`, `rows` helpers:

```ts
const taken = (id: string) => ({ code: 'PERSON_NAME_TAKEN', params: { id } });

it('a name the family already has, in any case, is refused with its holder', async () => {
  const f = newFamily();
  const a = await f.person();
  const ivan = await person(a, 'Иван Иванович');
  const res = await a.post('/people', { name: ' иван иванович ' }).expect(409);
  expect(res.body).toEqual(taken(ivan.id));
  const maria = await person(a, 'Мария');
  const ren = await a.patch(`/people/${maria.id}`, { name: 'ИВАН ИВАНОВИЧ' }).expect(409);
  expect(ren.body).toEqual(taken(ivan.id));
  expect((await people(a)).map((p) => p.name)).toEqual(['Иван Иванович', 'Мария']);
  expect(await audit(a, maria.id, 'person.rename')).toEqual([]);
});

it('a person may change the case of their own name', async () => {
  const f = newFamily();
  const a = await f.person();
  const m = await person(a, 'мария');
  await a.patch(`/people/${m.id}`, { name: 'Мария' }).expect(200);
});

it('another family may have the same name', async () => {
  const a = await newFamily().person();
  const b = await newFamily().person();
  await person(a, 'Anna');
  await person(b, 'Anna');
});

it('two creations of one name at once: one wins, the other is refused', async () => {
  const a = await newFamily().person();
  const [x, y] = await Promise.all([
    a.post('/people', { name: 'Пётр' }),
    a.post('/people', { name: 'пётр' }),
  ]);
  expect([x.status, y.status].sort()).toEqual([201, 409]);
  const winner = x.status === 201 ? x : y;
  const loser = x.status === 201 ? y : x;
  expect(loser.body).toEqual(taken(winner.body.id));
});
```

(Adapt the request helpers to how `Person` exposes `post`/`patch` — they return supertest `Test`s, which are thenables.)

- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/documents/people.spec.ts` — expect the four new tests to FAIL (201/200 instead of 409; the concurrent one gives 201+201).

- [ ] **Step 3: Migration** `pnpm db:new person_name_unique`; `up`: `drop index person_family_name_idx`, then `create unique index person_family_name_key on person (family_id, lower(name))`; `down` reverses it (back to the plain `person_family_name_idx`). Raw `sql` like `1797584353464_documents.ts`. Run `pnpm db:migrate`, then `pnpm db:types` (expect no change to `schema.ts`; commit it if it changes).

- [ ] **Step 4: Service** in `people.service.ts`:
  - `const nameTaken = (id: string) => new ConflictException({ code: 'PERSON_NAME_TAKEN', params: { id } })`.
  - `private isNameConflict(error: unknown): boolean` — `code === '23505'` and `constraint === 'person_family_name_key'` (the `pg` `DatabaseError`).
  - `private async holder(ctx: FamilyContext, name: string): Promise<string | undefined>` — in a fresh `familyDb.run`, `select id from person where lower(name) = lower($name)`.
  - `create` and `rename`: run the existing transaction; on `isNameConflict`, `holder()` → throw `nameTaken(id)`; if `holder()` finds no one (deleted meanwhile), run the write once more (a second conflict goes through the same path; a missing holder the second time rethrows the original error). The failed transaction rolls back, so no audit event is written.
- [ ] **Step 5: Controller** — `@ApiErrors(400, 403, 409)` on `create`, `@ApiErrors(400, 403, 404, 409)` on `rename`. Run `pnpm openapi && pnpm api-client:build`.

- [ ] **Step 6: Run** the people spec — PASS; then `pnpm --filter @swarm-keeper/api test` — all PASS.

- [ ] **Step 7: Docs** — `backend.md`: the `person` row says names are unique per family in any case (namesakes differ by spelling: patronymic, a year; real distinguishing attributes come with the link to `user` and the tree); the `/people` bullet: `POST` and `PATCH` with a name another person of the family has (any case) are `409 PERSON_NAME_TAKEN { id }`, `id` being that person; a case-only rename of oneself is allowed.

- [ ] **Step 8: Commit** — `feat(api): a family's people have unique names (PERSON_NAME_TAKEN)`, files above by path.

### Task 2: Web shows the refusal and picks the holder

**Files:**
- Modify: `libs/web/features/documents/src/data-access/errors.ts` (+ its `index.ts` export)
- Modify: `libs/web/features/documents/src/feature/people.page.ts`, `people.page.html`
- Modify: `libs/web/features/documents/src/feature/document.page.ts`
- Modify: `apps/web/src/i18n/documents/en.json`, `ru.json` (`errors.PERSON_NAME_TAKEN`, copy in Global Constraints)
- Modify: `docs/architecture/frontend.md` (A8a paragraph, line ~140), `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (line ~132)
- Test: `libs/web/features/documents/src/feature/people.page.spec.ts`, `document.page.spec.ts`

**Interfaces:**
- Consumes: the 409 body from Task 1.
- Produces: `takenPersonId(error: unknown): string | null` in `errors.ts` — `params.id` when the code is `PERSON_NAME_TAKEN`, else `null`. `PERSON_NAME_TAKEN` joins `KNOWN` and the `t(...)` key list comment.

- [ ] **Step 1: Write the failing tests.** In `people.page.spec.ts` (its `render`, `rows`, `http`, `settle`, `tick`, `snack`):
  - `'a name someone else has cannot be saved and says why'` — rename p2 (`Мария`) to `' иван петрович '`: `person-save` is disabled and the row shows the `PERSON_NAME_TAKEN` text (`'That name is taken'`); no PATCH is sent (`http.expectNone({ method: 'PATCH' })`).
  - `'a person may change the case of their own name'` — rename p2 to `'мария'`: Save enabled, PATCH sent with `{ name: 'мария' }`.
  - `'a server refusal stays under the field'` — rename p2 to `'Пётр'`, Save, flush the PATCH with status 409 and body `{ code: 'PERSON_NAME_TAKEN', params: { id: 'p3' } }`: the form stays open (`person-name-input` present), the row shows `'That name is taken'`, `snack` not called; flush the reload `/api/v1/people`.
  - In `document.page.spec.ts`: `'adding a name someone already has picks that person'` — in edit mode, emit `create('Пётр')` from `sk-person-input` (or click its "Add" option), flush `POST /api/v1/people` with 409 `{ code: 'PERSON_NAME_TAKEN', params: { id: 'p3' } }`, then flush `GET /api/v1/people` with `[{ id: 'p3', name: 'Пётр', documentCount: 0 }]`: a chip `Пётр` is shown, no snack-bar.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/web test` (run the full web suite; `--include` does not resolve feature packages) — the new tests FAIL.
- [ ] **Step 3: `errors.ts`** — add the code and `takenPersonId`.
- [ ] **Step 4: People page** —
  - `protected nameTaken(person: Person): boolean`: the trimmed typed name, lowercased, equals another person's lowercased name in `people.value()`, or equals the name the server last refused (`refused = signal<string | null>(null)`, cleared by `rename()`/`typed()` when the text changes).
  - `canSave` is false when `nameTaken(person)`.
  - `save` catches `PERSON_NAME_TAKEN` inside its action: sets `refused` and leaves the form open (no snack-bar); other errors keep the snack-bar path.
  - Template: a `<mat-error>` under the name input with `documents.errors.PERSON_NAME_TAKEN`, shown through an `ErrorStateMatcher` passed as `[errorStateMatcher]` that reads `nameTaken` (the field has no form control), so the outline turns to the theme's error color. `subscriptSizing="dynamic"` stays, so the long text wraps at 375 px.
- [ ] **Step 5: Document page** `createPerson` — catch inside the `run` action: when `takenPersonId(error)` gives an id, reload `peopleApi.list()` into `people`, find that id and add it to `draftPeople` with `addPerson`; when not found, rethrow (the snack-bar says it).
- [ ] **Step 6: i18n** — `errors.PERSON_NAME_TAKEN` in en and ru; `pnpm i18n:check` PASS.
- [ ] **Step 7: Run** `pnpm --filter @swarm-keeper/web test` — PASS; `pnpm lint && pnpm typecheck` — PASS.
- [ ] **Step 8: Docs** — `frontend.md`: after "The People page renames in place", add "; a name another person has, in any case, is refused under the field, and Add "name" on a document picks that person if someone else just added them". Roadmap: the "Next, its own step: namesakes" line becomes done: names unique per family, namesakes differ by spelling, real attributes come with the `user` link and the tree; design and plan paths.
- [ ] **Step 9: UI check (CLAUDE.md)** — with the API rebuilt and restarted (`pnpm --filter @swarm-keeper/api build`, restart), Playwright on `http://localhost:4200/people` as the dev owner (create two people from a document first): screenshots at 1440 and 375 px of: the list, rename open, a taken name (error under the field, Save disabled), long text in the field. Fix and re-shoot until clean.
- [ ] **Step 10: Commit** — `feat(web): a taken person name is said under the field and picked on a document`, files above by path.

### Finish

- [ ] `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` all PASS.
- [ ] Final review of the branch by a fresh reviewer (Opus), fix Critical/Important, then the PR.
