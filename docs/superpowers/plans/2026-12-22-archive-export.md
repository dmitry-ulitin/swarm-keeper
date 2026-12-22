# A10b Archive export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member downloads everything of theirs, an owner or admin the family archive, and a departed person their private files from the email, as ZIP parts with JSON sidecars.

**Architecture:** An archive export is an `export` row of kind `mine`, `family` or `departed` with `export_part` rows planned at request time. Each part is one job in `export.build-large`; finishing a part queues the next in the same transaction, and the last one queues `export.announce`, which sends the email. Departed people use their own controller, whose access rule is "owns private assets marked `trashed_with_member` in this family". A10a's selection and album exports keep their code path.

**Tech Stack:** Kysely migrations, PostgreSQL 18 RLS, pg-boss, NestJS, yazl (yauzl in tests), Vitest; Angular 22, Material, Transloco; Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-archive-export-design.md`

## Global Constraints

- `PART_MAX_BYTES = 10 * 2 ** 30`, `PART_MAX_ITEMS = 5000`; a larger single file is a part by itself. A10a's `EXPORT_MAX_*` do not apply to archive exports.
- One archive export `queued`/`building` per person and family: else `429 EXPORT_BUSY { maxActive: 1 }`. A10a's limit of 3 does not count archive exports, nor the reverse.
- Codes: nothing to pack `422 EXPORT_EMPTY`; part not ready `409 EXPORT_NOT_READY`; `/file` on an archive export `409 EXPORT_IN_PARTS`; missing or another person's `404 EXPORT_NOT_FOUND`; nothing left for a departed person, or no such family, `404 NOT_FOUND`.
- Retention: 7 days from the last part (`EXPORT_KEEP_DAYS`); for `departed` the earlier of that and the erase date (`min(deleted_at) + TRASH_DAYS`).
- Format is always `original`. Order is `sort_at asc, id asc`. Entries are stored, not compressed.
- Audit: only `archive.export` for `family`, `targetType: 'family'`, `params: {}`. Never a count.
- Objects go through `orphan_object`, never deleted inside a transaction.
- A route change: `pnpm openapi && pnpm api-client:build`. A migration: `pnpm db:types`. Commit the generated files.
- Web: no literal text, tokens only, no `::ng-deep`/`!important`/`.mat-mdc-*`, en and ru, checked at 1440 and 375.
- Commits: Conventional Commits, ending with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

- `IMG_0001.jpg` twice in one year but in different parts: unpacked together, neither overwrites the other. → Task 2.
- A family photo that also sits in another member's private album: that album's title is not in the sidecar. → Task 3.
- An owner demoted to member between parts of a family export: it fails, and the built parts are removed. → Task 4.
- A departed person who rejoins while their export is being built: the build stops and leaves no objects. → Task 5.
- Two quick clicks on "Prepare": one export, the second answer is `EXPORT_BUSY`, not a 500. → Task 2.

---

### Task 1: Data

**Files:**
- Create: `apps/api/migrations/<timestamp>_archive_export.ts` (`pnpm db:new archive_export`)
- Modify: `apps/api/src/database/schema.ts` (generated), `apps/api/src/modules/exports/export-limits.ts`
- Test: `apps/api/src/modules/exports/export-tables.spec.ts`

**Interfaces — Produces:**
- `export.kind` check: `selection | album | mine | family | departed`.
- `export_part`: `id uuid` (uuidv7), `family_id`, `export_id` (→ `export.id`, on delete cascade), `number int`, `asset_ids uuid[]`, `entry_names text[]`, `bytes bigint`, `size bigint null`, `status text` (`queued | building | ready`, default `queued`), `storage_key text null`, `updated_at`; unique `(export_id, number)`; `enable_family_rls('export_part')`.
- Partial unique index `export_one_archive_idx` on `export (family_id, user_id)` where `kind in ('mine','family','departed') and status in ('queued','building')`.
- Constants `PART_MAX_BYTES`, `PART_MAX_ITEMS`, `EXPORT_ANNOUNCE = 'export.announce'`; `partKey(familyId, exportId, number, attempt): string` → `exports/<family>/<export>-<number>-<attempt>.zip`; `interface BuildPartJob extends BuildExportJob { part: number }`.

- [ ] **Step 1: Failing tests:** `'a part is invisible outside its family'` (insert in one family, `FamilyDb.run` of another selects 0 rows); `'a second archive export in progress violates export_one_archive_idx'`; `'a selection export beside an archive export is allowed'`; `'deleting an export deletes its parts'`.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/api exec vitest run src/modules/exports/export-tables.spec.ts`. Expected: FAIL, no table `export_part`.
- [ ] **Step 3: Write the migration** with a working `down` (delete archive exports, drop the table and index, restore the old check), then `pnpm db:migrate && pnpm db:types`; add the constants.
- [ ] **Step 4: Run** the spec and `src/database/migrations.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): tables for archive exports`.

### Task 2: Planning and the request routes

**Files:**
- Create: `apps/api/src/modules/exports/part-plan.ts`, `part-plan.spec.ts`, `archive-exports.service.ts`, `archive-exports.controller.ts`, `archive-exports.spec.ts`
- Modify: `exports.service.ts`, `exports.controller.ts`, `exports.module.ts`, `openapi.ts`, `testing.ts` (same folder); `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts` (generated)

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `interface PlanFile { id: string; originalName: string; kind: string; sortAt: string | null; createdAt: Date; bytes: number }`
  - `planParts(files: PlanFile[]): { assetIds: string[]; entryNames: string[]; bytes: number }[]`
  - `sidecarName(entry: string): string` → `<entry>.json`
  - `ArchiveExportsService.estimate(ctx, kind: 'mine' | 'family'): Promise<{ items: number; bytes: number; parts: number }>` and `.create(ctx, kind): Promise<ExportView>`
  - `startArchiveExport(trx, jobs: JobsService, ctx, kind: 'mine' | 'family' | 'departed', files: PlanFile[]): Promise<ExportView>`: inserts the export and parts, queues part 1 in `EXPORT_BUILD_LARGE` with `EXPORT_RETRY`; a violation of `export_one_archive_idx` becomes `EXPORT_BUSY`
  - `ExportView.kind` widened; `ExportView.parts: { number: number; size: number | null; status: 'queued' | 'building' | 'ready' }[]` (empty for A10a kinds)
  - `ExportsService.partUrl(ctx, id, number): Promise<string>`

- [ ] **Step 1: Failing unit tests** for `planParts`: photos go to `2024/a.jpg` (year from `sortAt`, else `createdAt`), documents to `Documents/a.pdf`; three 6 GiB files → 3 parts; a 12 GiB file between two small ones → 3 parts; 5001 small files → 5000 + 1; two `IMG_0001.jpg` of 2024 in different parts → `2024/IMG_0001.jpg` and `2024/IMG_0001 (2).jpg`; `a.jpg` beside a file named `a.jpg.json` → no entry equals another's sidecar name.
- [ ] **Step 2: Failing route tests:**
  - `'mine packs the caller’s live files, private and documents included'`: own private photo, own family document, own trashed photo, another's family photo → `items` 2
  - `'family packs family files and the caller’s own private ones'`: another member's private file is not counted
  - `'a member and a viewer cannot ask for the family archive'` → 403; `'an admin with a password and no 2FA gets TWO_FACTOR_REQUIRED'`
  - `'a viewer may take what is theirs'` → 201
  - `'two requests at once leave one export'`: `Promise.all` of two posts → statuses sorted `[201, 429]`, `params { maxActive: 1 }`
  - `'an archive export does not use up the three downloads'`
  - `'only the family export is audited, without counts'`: one `archive.export` event, `params` equals `{}`
  - `'nothing of mine is EXPORT_EMPTY'`; `'/file answers EXPORT_IN_PARTS'`; `'a part not built yet is EXPORT_NOT_READY'`; `'another member’s part is EXPORT_NOT_FOUND'`
- [ ] **Step 3: Run** both specs. Expected: FAIL.
- [ ] **Step 4: Implement.** Routes: `POST /exports/mine`, `/exports/mine/estimate` (`asset:read`); `POST /exports/family`, `/exports/family/estimate` (`archive:export`); `GET /exports/:id/parts/:n/file` (302, `Cache-Control: private, no-store`). Operation ids `createMyArchive`, `estimateMyArchive`, `createFamilyArchive`, `estimateFamilyArchive`, `downloadExportPart`. Files come from `visibleAssets`, plus `owner_id = ctx.userId` for `mine`. `export.name` is `my-archive-YYYY-MM-DD` or `family-archive-YYYY-MM-DD`; a part downloads as `<name>-<number>.zip`. `export.asset_ids` stays `{}`; the parts hold the ids. The A10a active count filters on its two kinds. `list` excludes `departed`.
- [ ] **Step 5: Regenerate** OpenAPI and the client; run `oasdiff` as in `.github/workflows/ci.yml` against `git show main:apps/api/openapi.json`. Expected: no ERR.
- [ ] **Step 6: Run** the whole `exports` folder's specs. Expected: PASS, A10a's included.
- [ ] **Step 7: Commit** `feat(api): ask for an archive export`.

### Task 3: Sidecars

**Files:**
- Create: `apps/api/src/modules/exports/sidecar.ts`, `sidecar.spec.ts`

**Interfaces — Produces:**
- `sidecars(trx: Transaction<DB>, ctx: FamilyContext, kind: 'mine' | 'family' | 'departed', assetIds: string[]): Promise<Map<string, Sidecar>>`
- `Sidecar`: `version: 1`, `originalName`, `kind`, `takenAt: { local: string; offsetMinutes: number | null } | null`, `fileModifiedAt: string | null`, `uploadedAt: string`, `uploadedBy: string | null`, `visibility`, `location: { latitude, longitude, altitude } | null`, `camera: { make, model, lens } | null`, `albums: string[]`, `tags: string[]`, `people: string[]`, `document: { title: string; date: string | null } | null`. Check in `media/metadata.ts` that `taken_at_offset` is in minutes; if not, name the field after its real unit.

- [ ] **Step 1: Failing tests:** `'holds the date, place, camera, uploader, tags and people'` (exact object); `'a document carries its title and date'`; `'names a family album and the requester’s own private one, never another member’s private album'`; `'a departed person sees only their own hidden albums'`; `'a file with no metadata has nulls and empty lists'`.
- [ ] **Step 2: Run** the spec. Expected: FAIL.
- [ ] **Step 3: Implement**, one query per relation for the whole id list, not per asset. Albums come from `visibleAlbums`; for `departed`, from albums with `author_id = ctx.userId` and `hidden_with_member_at` set. Local time is read as text with `LOCAL_TEXT`. Arrays are sorted.
- [ ] **Step 4: Run.** Expected: PASS. **Commit** `feat(api): metadata sidecars for the archive export`.

### Task 4: Building the parts, the email, cleanup

**Files:**
- Create: `apps/api/src/modules/exports/build-part.ts`, `build-part.spec.ts`, `zip-upload.ts`, `departed.ts`, `announce-export.ts`, `announce-export.spec.ts`, `export-email.ts`, `export-email.spec.ts`, `mail/i18n/en.json`, `mail/i18n/ru.json`
- Modify: `build-export.ts`, `export-jobs.ts`, `export-cleanup.ts` (+ spec), `exports.service.ts` (`remove`), `exports.module.ts`; `identity/auth-env.ts` (+ spec), `identity/index.ts`, `identity/member-files.ts` (+ spec); `.env.example`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `zip-upload.ts`: the stream, upload and abort handling now inside `BuildExport.build`/`drained`, extracted for both builders with no behavior change.
  - `departedAssets(trx, ctx)` in `exports/departed.ts`: assets with `owner_id = ctx.userId`, `visibility = 'private'`, `trashed_with_member`, `deleted_at > now() - TRASH_DAYS days`.
  - `BuildPart.run(job: BuildPartJob, attempt: JobAttempt): Promise<void>`
  - `publicUrl(env?): string` in `auth-env.ts`: `BETTER_AUTH_URL` alone, failing closed as `authEnv` does, so the worker needs no auth secret.
  - `exportStorageKeys(trx, familyId, exportIds: string[]): Promise<string[]>` in `identity/member-files.ts`, exported from `identity/index.ts`: the keys of the exports and their parts.

- [ ] **Step 1: Extract `zip-upload.ts`**; run `build-export.spec.ts`. Expected: PASS unchanged. Commit `refactor(api): share the ZIP upload between builders`.
- [ ] **Step 2: Failing tests** for `BuildPart`:
  - `'a part holds each original byte for byte, each with its sidecar'`
  - `'finishing a part queues the next; the last makes the export ready for 7 days and queues one announcement'`
  - `'a retry rebuilds only its part'`: part 1's key and size unchanged
  - `'a repeated job for a part already ready changes nothing'`
  - `'a file made private or trashed since the request is skipped and counted'`
  - `'a demoted owner’s family export fails with NOT_A_MEMBER and its parts are orphaned'`
  - `'the last failed attempt fails the export and orphans the built parts'`
  - `'cancel between parts builds nothing more and orphans the built parts'`
  - `'a departed export expires on the erase date when that comes first'`
- [ ] **Step 3: Failing tests** for the rest: the email in en and ru has the subject, the part count, the expiry date and the link (`/settings/downloads`, or `/private-files/<familyId>` for `departed`); `'an export deleted before the announcement sends nothing'`; cleanup, `remove` and `dropMemberExports` orphan every part's object; `publicUrl` throws in production when unset and works without a secret.
- [ ] **Step 4: Run.** Expected: FAIL.
- [ ] **Step 5: Implement.** The access check at each part's start: `memberCan(..., 'asset', 'read')` for `mine`, `memberCan(..., 'archive', 'export')` for `family`, none for `departed`; files are then filtered through `visibleAssets` or `departedAssets`. Every write requires the part to hold this attempt's `storage_key`. `done` and `skipped` on the export are the finished parts' totals plus this attempt's progress, so a retry does not double count. In `ExportJobs` the large lane takes both job shapes: `'part' in job` goes to `BuildPart`. `export.announce` uses `{ retryLimit: 5, retryBackoff: true }`. `ExportsModule` imports `MailModule`.
  Email copy: subject "Your archive is ready" / «Ваш архив готов»; body "Your archive is ready, parts: {parts}. You can download it until {date}." / «Архив готов, частей: {parts}. Скачать можно до {date}.»; action "Open downloads" / «Открыть загрузки».
- [ ] **Step 6: Run** the `exports`, `identity` and worker specs. Expected: PASS.
- [ ] **Step 7: Commit** `feat(api): build archive exports part by part and announce them`.

### Task 5: Departed people

**Files:**
- Create: `apps/api/src/modules/exports/departed.service.ts`, `departed.controller.ts`, `departed.spec.ts`
- Modify: `exports.module.ts`, `openapi.ts`, generated files; `identity/member-files.ts` (`restoreMemberFiles`), `identity/members.service.ts` (`tell`), `identity/mailer.ts`, `identity/auth-emails.ts`, `identity/mail/i18n/{en,ru}.json` and their specs

**Interfaces — Produces:** `GET /departed/:familyId` → `DepartedFiles { familyName, items, bytes, parts, eraseAt, export: Export | null }`; `POST /departed/:familyId/export` → 201 `Export`; `DELETE /departed/:familyId/export` → 204; `GET /departed/:familyId/export/parts/:n/file` → 302. Operation ids `getDepartedFiles`, `createDepartedExport`, `deleteDepartedExport`, `downloadDepartedPart`. `FamilyExitMail` gains `url: string`.

- [ ] **Step 1: Failing tests:**
  - `'a removed member sees and downloads their private files without rejoining'`: remove, summary, start, run the part, 302
  - `'files trashed before leaving are not included'`
  - `'a stranger, a current member and a missing family get the same 404'`: equal status and body, also for a malformed id
  - `'needs a session'` → 401
  - `'after the erase date there is nothing'` → 404 before the nightly purge has run
  - `'nothing about it reaches the audit log'`
  - `'rejoining during the build drops the export and leaves no objects'`
  - emails: both carry `<base>/private-files/<familyId>`, and the text is identical with and without private files
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** No `@RequirePermission`: the global guard requires a session, and `ctx` is `{ familyId: <validated uuid param>, userId: <session user> }`. Every method first requires a row from `departedAssets`, else `404 NOT_FOUND`. `restoreMemberFiles` deletes the person's `departed` exports and orphans their objects.
  Email line, before the "back" paragraph: "If you had private files there, you can download them until that date: sign in with the same account." / «Если у вас там были личные файлы, их можно скачать до этой даты: войдите в тот же аккаунт.»; action "Your private files" / «Ваши личные файлы».
- [ ] **Step 4: Regenerate** OpenAPI and the client; run the `exports`, `identity` and `assets/trash` specs. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): departed members download their private files`.

### Task 6: Downloads page

**Files (in `libs/web/features/downloads/src`):**
- Create: `feature/archive.dialog.{ts,html,scss,spec.ts}`, `ui/export-parts.{ts,html,scss}`
- Modify: `data-access/exports-api.ts`, `feature/downloads.page.{ts,html,scss,spec.ts}`; `apps/web/src/i18n/downloads/{en,ru}.json`

**Interfaces — Produces:** `ExportsApi.estimateArchive(kind)`, `.createArchive(kind)`, `.partUrl(id, n)`; `ExportParts` with inputs `parts: ExportPart[]` and `url: (n: number) => string`, reused in Task 7.

- [ ] **Step 1: Failing tests:** the family action shows only with `archive:export`; the dialog shows files, size and parts, and for `family` the note about other members' private files; `EXPORT_BUSY` and `EXPORT_EMPTY` have their own texts, with Start disabled when empty; a ready archive lists a Download link per part; a building one shows progress, links for the parts already ready, and Cancel; an archive export never starts downloading by itself.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/feature-downloads test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Copy: "Download everything of mine" / «Скачать всё моё»; "Download the family archive" / «Скачать архив семьи»; note "Other members' private files are not included." / «Личные файлы других участников сюда не входят.»; busy "An archive is already being prepared." / «Архив уже готовится.»; "We'll email you when it is ready." / «Пришлём письмо, когда всё будет готово.»; part "Part {n} · {size}" / «Часть {n} · {size}». `data-test`: `archive-mine`, `archive-family`, `archive-start`, `export-part`.
- [ ] **Step 4: Run** the tests and `pnpm lint`. Expected: PASS.
- [ ] **Step 5: Look** at 1440 and 375, en and ru, compact and large: empty, dialog (loading, ready, error), building, ready with several parts, failed. Fix and repeat.
- [ ] **Step 6: Commit** `feat(web): download everything of mine or the family archive`.

### Task 7: Your private files page

**Files:**
- Create: `libs/web/features/downloads/src/feature/private-files.page.{ts,html,scss,spec.ts}`, `private-files.routes.ts`, `data-access/departed-api.ts`
- Modify: `libs/web/features/downloads/src/index.ts`, `apps/web/src/app/app.routes.ts` (+ spec), `apps/web/src/i18n/downloads/{en,ru}.json`

**Interfaces — Produces:** `PRIVATE_FILES_ROUTES`, mounted at `private-files/:familyId` inside the shell, under `authGuard` but without `familyGuard`.

- [ ] **Step 1: Failing tests:** shows the family name, files, size and erase date; Prepare starts and then polls every `POLL_MS`; parts are listed when ready; a 404 shows the empty state, another error shows Retry; the route matches for a user with no family.
- [ ] **Step 2: Run** the `feature-downloads` and `web` tests. Expected: FAIL.
- [ ] **Step 3: Implement.** Copy: title "Your private files" / «Ваши личные файлы»; "Available until {date}, then they are erased." / «Доступны до {date}, потом будут стёрты.»; "Prepare the archive" / «Подготовить архив»; empty "There is nothing here to download. The files were erased, or you are in the family again." / «Здесь нечего скачивать. Файлы уже стёрты, или вы снова в семье.» `data-test`: `private-files`, `private-prepare`, `private-empty`.
- [ ] **Step 4: Run** the tests and `pnpm lint`. Expected: PASS.
- [ ] **Step 5: Look** as in Task 6: files waiting, building, ready, empty, error, and the header for a user with no family.
- [ ] **Step 6: Commit** `feat(web): a departed member's private files`.

### Task 8: End to end and docs

**Files:**
- Create: `apps/web-e2e/tests/archive-export.spec.ts`
- Modify: `docs/architecture/{backend,authentication,frontend}.md`, `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`, `docs/superpowers/specs/2026-12-15-nas-deployment-design.md`, `CLAUDE.md`, `apps/web-e2e/playwright.config.ts` if the worker lacks the mail settings

- [ ] **Step 1: Write the scenarios:**
  - `'a member takes everything of theirs'`: upload two photos, start, get the email in Mailpit, download the part; the ZIP has each photo's bytes and a `.json` for each
  - `'a removed member takes private files from the email'`: upload a private photo, the owner removes the member, sign out, open the email's link, sign in, land on the page, prepare, download; the bytes match
- [ ] **Step 2: Run** `pnpm e2e` (all specs, both languages). Expected: PASS.
- [ ] **Step 3: Update the docs.** `backend.md`: `export_part`, the part chain, sidecar format, `/departed`, retention, the temporary second copy in storage. `authentication.md`: who exports what, the departed access rule. `frontend.md`: both screens. Roadmap: A10b settled, A6c's deferred item closed. NAS design and `CLAUDE.md`: the worker now needs `BETTER_AUTH_URL`, `SMTP_URL` and `MAIL_FROM`. `CLAUDE.md` invariant: `ctx` may also come from a departed person's own marked files, in the `departed` routes only.
- [ ] **Step 4: Run** `pnpm lint && pnpm typecheck && pnpm build && pnpm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `test(e2e): archive export` and `docs: archive export in the architecture docs and roadmap`.
