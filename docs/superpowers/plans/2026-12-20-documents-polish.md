# A8a+ Documents Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PDFs go to Documents from any upload, skipped files are explained where they were dropped, "Show to family" never disappears, viewer Undo stops pulling the user back, and a Tags page renames and merges tags.

**Architecture:** One additive API route (`POST /documents/tags/rename`) in the existing `documents` module, done in one `FamilyDb.run` transaction with an audit event. The web changes stay inside the existing features: `feature-upload` (queue, indicator, button), `feature-gallery` (viewer) and `feature-documents` (new `TagsPage` on `/tags`).

**Tech Stack:** NestJS + Kysely + PostgreSQL (RLS), Angular 22 zoneless + Material + Transloco, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-20-documents-polish-design.md`

## Global Constraints

- All routes are under `/api/v1` and the change is additive. Every route has `@ApiOperation({ operationId })` and `@ApiErrors(...)`. Run `pnpm openapi && pnpm api-client:build` and commit both files.
- Errors are `{ code, params }`, never text. The new code is `TAG_NOT_FOUND` with `params: {}`.
- A state change writes an `audit_event` in the same transaction. Changed documents get `asset.updated_at` bumped.
- Templates contain no literal text. Every key goes in both `en.json` and `ru.json`, plurals use ICU, and `pnpm lint` runs the i18n check.
- Styling uses tokens only: no raw colours or px, and no new `::ng-deep`, `!important` or `.mat-mdc-*` overrides.
- Standalone components, OnPush, signals. Features never import each other: the upload feature may use `@swarm-keeper/web-ui` (`ActionSnackBar`) and `@swarm-keeper/web-core`.
- Tag names are trimmed, 1–100 characters (`MAX_TAG` in `document-input.ts`).
- Rename right: `asset:create`. Rename scope: only documents the caller sees (`visibleAssets` + `kind = 'document'`).
- Out of scope: namesakes, renaming tags elsewhere, deleting tags, gluing pages.

## Review Focus

1. A rename whose `from` is carried only by another member's private document answers `404 TAG_NOT_FOUND` and leaves that document untouched. The caller learns nothing. (Task 1)
2. A merge where one document carries both tags leaves exactly one link, with the target spelling. No 500 from the unique `(asset_id, tag_id)` constraint. (Task 1)
3. Renaming into a name that only another member's private document uses is a plain rename for the caller. Their private document keeps its own spelling, and the count covers only the caller's documents. (Task 1)
4. A mixed drop on the timeline (photos, a PDF and a `.docx`): the photos go to photos, the PDF to documents, and the message counts 1 skipped with the "not photos, videos or PDFs" reason. (Tasks 2, 3)
5. Viewer Undo after the viewer has closed restores without navigating. Undo while still in the viewer goes back to the restored photo. (Task 4)

---

### Task 1: API: rename and merge tags

**Files:**
- Modify: `apps/api/src/modules/documents/document-input.ts`: `parseTagRename(body: unknown): { from: string; to: string }`, using `parseText(value, MAX_TAG, 'from' | 'to')` and `invalid('body')` when the body is not an object.
- Modify: `apps/api/src/modules/documents/links.ts`: `moveTag(trx, ctx, assetIds: string[], fromTagId: string, to: string): Promise<void>`.
- Modify: `apps/api/src/modules/documents/documents.service.ts`: `renameTag(ctx: FamilyContext, input: { from: string; to: string }): Promise<{ name: string; count: number }>`.
- Modify: `apps/api/src/modules/documents/documents.controller.ts`: `@Post('tags/rename')`, declared before `@Get(':id')`.
- Modify: `apps/api/src/modules/documents/openapi.ts`: schemas `TagRename { from, to }` (required strings, `minLength` 1, `maxLength` 100) and `TagRenameResult { name, count }`.
- Regenerate: `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`.
- Docs: `docs/architecture/backend.md` (the route next to `GET /documents/tags`, and the audit `tag.rename { from, to, count }`), `docs/architecture/authentication.md` (renaming a tag needs `asset:create` and covers the documents the caller sees).
- Test: `apps/api/src/modules/documents/documents.spec.ts`, new `describe('POST /documents/tags/rename')`.

**Interfaces:**
- Produces: `POST /api/v1/documents/tags/rename`, body `{ from: string; to: string }`, response `200 { name: string; count: number }`, `operationId` `renameDocumentTag`. Errors: `400 INVALID_REQUEST { field }`, `403 FORBIDDEN`, `404 TAG_NOT_FOUND`. The api-client types are `TagRename` and `TagRenameResult`.

- [ ] **Step 1: Write the failing tests.** Use the spec's existing helpers (`newFamily`, `document`, `tags`, `rows`). Add a `rename = (who, from, to) => who.post('/documents/tags/rename', { from, to })` helper following the `patch` pattern.
  - `renames a tag on every document the caller sees`: A tags d1 and d2 with `['паспорт']`. Rename `паспорт` → `Паспорт РФ` gives 200 `{ name: 'Паспорт РФ', count: 2 }`, and `tags(a)` equals `[{ name: 'Паспорт РФ', count: 2 }]`.
  - `a case-only rename changes the spelling`: `пАСПОРТ` → `Паспорт` gives count 1, and the document's `tags` are `['Паспорт']`.
  - `merges into an existing tag, one link per document`: d1 has `['Паспорт', 'паспорта']` and d2 has `['паспорта']`. Rename `паспорта` → `Паспорт` gives count 2, and `tags(a)` equals `[{ name: 'Паспорт', count: 2 }]`. d1's `tags` equal `['Паспорт']`.
  - `leaves another member's private document alone`: B has a private document tagged `паспорт`, and A has a family document tagged `Паспорт`. A renames to `Документ`, with count 1. B's document still has `['паспорт']`, and `tags(b)` lists both `паспорт` (1) and `Документ` (1).
  - `a tag only on someone else's private document is not found`: A renames B's private-only `секрет` and gets 404 `{ code: 'TAG_NOT_FOUND', params: {} }`. B's tags are unchanged.
  - `renaming into a name only a private document uses is a plain rename`: B has a private `Архив`. A renames their own `архив-1` → `архив` and gets count 1. B still sees `Архив` on their document. A's document shows `архив`.
  - `a viewer may not rename`: 403 `FORBIDDEN`.
  - `another family's tag is not found`: 404.
  - `validates names`: `{ from: '', to: 'x' }` gives 400 with `field: 'from'`; `{ from: 'x', to: 'y'.repeat(101) }` gives 400 with `field: 'to'`.
  - `bumps the documents and audits once`: after the rename, `asset.updated_at` has moved for the changed documents, and exactly one `audit_event` exists with `action = 'tag.rename'`, `target_type = 'tag'` and `params = { from, to, count }`.

- [ ] **Step 2: Run them and check they fail.** Run `pnpm --filter @swarm-keeper/api exec vitest run src/modules/documents/documents.spec.ts -t "tags/rename"`. Expected: they fail with 404 (no such route).

- [ ] **Step 3: Implement.**
  1. `renameTag` runs inside `familyDb.run`. If `documentRights(...).create` is false, it throws `403 FORBIDDEN`.
  2. It looks up the source tag: `select id from tag where lower(name) = lower(from)`.
  3. It collects the ids of live documents the caller sees that carry that tag: `visibleAssets(trx, ctx)` joined to `assetTag` on `tagId`, with `asset.kind = 'document'`, locked with `forUpdate().of('asset')` like `PATCH`. If the tag or that set is missing, it throws `404 TAG_NOT_FOUND`.
  4. It ensures the target tag: `insert … on conflict (family_id, lower(name)) do nothing`, then selects its id.
  5. `moveTag` inserts the target links for the assets, upserting on `(asset_id, tag_id)` with `name = to`. When the target is a different tag, it then deletes the source links for those assets. When the target is the source (a case-only rename), the upsert just updates `name`.
  6. It bumps `asset.updated_at` for the ids and writes one `recordAuditEvent` with `action: 'tag.rename'`, `targetType: 'tag'`, `targetId: <source tag id>` and `params: { from, to, count }`.
  7. Answers `{ name: to, count: ids.length }`.

  The controller uses `@RequirePermission('asset', 'read')` (rights are checked in the service, as in `update`), `@ApiBody({ schema: ref('TagRename') })`, `@ApiOkResponse({ schema: ref('TagRenameResult') })`, `@HttpCode(200)` and `@ApiErrors(400, 403, 404)`.

- [ ] **Step 4: Run the tests and check they pass.** Run the same command, then the whole `src/modules/documents/` folder. Expected: everything passes.

- [ ] **Step 5: Regenerate the contract.** Run `pnpm openapi && pnpm api-client:build`. Expected: `apps/api/openapi.json` and `libs/web/api-client/src/schema.ts` change only by the new path and the two schemas.

- [ ] **Step 6: Update the docs.** Edit `backend.md` and `authentication.md` as listed under **Files**.

- [ ] **Step 7: Commit.** `feat(api): rename and merge document tags`.

---

### Task 2: Web: the upload queue sends PDFs to Documents and counts skipped files per run

**Files:**
- Modify: `libs/web/features/upload/src/data-access/mime.ts`: `mimeFor` accepts a PDF without `kind`. Export `PDF_MIME = 'application/pdf'`.
- Modify: `libs/web/features/upload/src/data-access/upload-queue.ts`.
- Modify: `libs/web/features/upload/src/feature/upload-button.ts`: `accept="image/*,video/*,application/pdf"`.
- Modify: `apps/web/src/i18n/upload/en.json` and `ru.json`: `upload.summary.skipped` gets the reason "not photos, videos or PDFs" (ru: «не фото, видео или PDF»).
- Modify: `libs/web/features/upload/src/feature/testing.ts`: `fakeQueue` gains `skippedAlone` and the new run fields.
- Test: `mime.spec.ts`, `upload-queue.spec.ts`.

**Interfaces:**
- Produces in `upload-queue.ts`:
  - `export type SkipPlace = 'media' | 'documents';`
  - `UploadRunResult` gains `skipped: number` (files of this run's drops that could not go) and `skippedPlace: SkipPlace` (the place of the latest such drop; `'media'` when none).
  - `readonly skippedAlone: Observable<{ count: number; place: SkipPlace }>`. It emits when an `add()` call queues nothing but skipped at least one file that is not an archive.
- An item's `kind` is `'document'` when `kind === 'document'` or the file's mime is `PDF_MIME`. Its `entry.document` is set the same way, so `init` sends `kind: 'document'`.

- [ ] **Step 1: Write the failing tests.**
  - `mime.spec.ts`: `mimeFor({ name: 'a.pdf', type: 'application/pdf' })` is `'application/pdf'`. `mimeFor({ name: 'scan.PDF', type: '' })` is `'application/pdf'`. `mimeFor({ name: 'a.docx', type: '' })` is `null`. Update the existing expectation that a PDF without `kind` is `null`.
  - `upload-queue.spec.ts`, `queues a PDF dropped without a kind as a document`: `add([jpg, pdf])` gives item kinds `['photo', 'document']`, and the PDF's `init` call has `kind: 'document'`.
  - `counts skipped files in the run with their place`: `add([jpg, docx])` runs to the end, and `lastRun()` has `skipped: 1` and `skippedPlace: 'media'`. `add([mp4], 'document')` together with an image gives `skipped: 1` and `skippedPlace: 'documents'`.
  - `a drop with nothing to upload says so at once`: subscribe to `skippedAlone`, then `add([docx, txt])`. It emits `{ count: 2, place: 'media' }`, and `lastRun()` stays as it was. `add([zip])` emits nothing, because archives keep their own message.
  - `a new run starts its skipped count from zero`: the second run's `lastRun().skipped` counts only its own drops.

- [ ] **Step 2: Run them and check they fail.** Run `cd apps/web && pnpm exec ng test --watch=false --filter='UploadQueue|mimeFor'`. Expected: the new tests fail.

- [ ] **Step 3: Implement.** Add a `runSkipped` signal `{ count: number; place: SkipPlace }`, reset in `joinBatch` when the run is fresh. In `add()`, after `joinBatch`, add this call's skipped count with `place = kind === 'document' ? 'documents' : 'media'`. When `added.length === 0` and `skipped > 0`, emit `skippedAlone` instead. `lastRun` reads `runSkipped`.

- [ ] **Step 4: Run the tests and check they pass.** Run the same command. Expected: they pass.

- [ ] **Step 5: Commit.** `feat(web): PDFs go to Documents from any upload`.

---

### Task 3: Web: the end-of-run message explains skipped files and keeps Show to family

**Files:**
- Modify: `libs/web/features/upload/src/feature/upload-indicator.ts`.
- Modify: `apps/web/src/i18n/en.json` and `ru.json` (the `shell` scope). New keys:
  - `shell.uploadSkipped`: en `"{count, plural, one {# file skipped} other {# files skipped}}: not photos, videos or PDFs"`; ru `"{count, plural, one {# файл пропущен} few {# файла пропущено} many {# файлов пропущено} other {# файла пропущено}}: не фото, видео или PDF"`.
  - `shell.uploadSkippedDocuments`: the same counts. en ends `": not PDFs or images"`, ru ends `": не PDF и не изображения"`.
- Test: `libs/web/features/upload/src/feature/upload-indicator.spec.ts`. Add `ActionSnackBar` to the providers as a `{ open: vi.fn(() => choice) }` fake, the way `viewer.page.spec.ts` does.

**Interfaces:**
- Consumes: `UploadRunResult.skipped`, `UploadRunResult.skippedPlace` and `UploadQueue.skippedAlone` from Task 2. `ActionSnackBar.open(message, actions, { duration })` from `@swarm-keeper/web-ui`, which emits the index of the action taken.

- [ ] **Step 1: Write the failing tests.**
  - `adds skipped files to the run's message with the reason for the place`: a run with `done: 2, skipped: 1, skippedPlace: 'media'` gives the message `'2 files uploaded · 1 file skipped: not photos, videos or PDFs'`. With `'documents'`, it ends `': not PDFs or images'`.
  - `says at once when nothing in a drop could go`: `skippedAlone.next({ count: 2, place: 'media' })` calls `MatSnackBar.open('2 files skipped: not photos, videos or PDFs', undefined, { duration: 6000 })`.
  - `offers Show to family and Details together`: a run with new files and one convertible item calls `ActionSnackBar.open(message, ['Show to family', 'Details'], { duration: 0 })`. Choice 0 shares the run (`queue.shareLastRun` is called), and choice 1 navigates to `/upload`.
  - Keep the existing tests green. A run with only one action still uses `MatSnackBar.open`.

- [ ] **Step 2: Run them and check they fail.** Run `cd apps/web && pnpm exec ng test --watch=false --filter='UploadIndicator'`. Expected: the new tests fail.

- [ ] **Step 3: Implement.** In `announce`:
  - Push the skipped text when `run.skipped > 0`.
  - Set `share = run.assetIds.length > 0 && !run.shared`, whatever `details` is.
  - When `share && details`, open `ActionSnackBar` with `[uploadShare, uploadDetails]` and `duration: 0`. Otherwise keep today's single action.

  Subscribe to `queue.skippedAlone` with `takeUntilDestroyed()`. List the new keys in the file's `t(...)` comment.

- [ ] **Step 4: Run the tests and check they pass.** Run the same command. Expected: they pass.

- [ ] **Step 5: Commit.** `fix(web): the upload message explains skipped files and keeps Show to family`.

---

### Task 4: Web: viewer Undo does not pull the user back

**Files:**
- Modify: `libs/web/features/gallery/src/feature/viewer.page.ts`: a private `alive` flag, cleared through `DestroyRef.onDestroy`. `undo(id)` and `undoDocument(id)` navigate to `this.path(id)` only while `alive`. The reload of the list beneath still happens either way.
- Test: `libs/web/features/gallery/src/feature/viewer.page.spec.ts`.

- [ ] **Step 1: Write the failing tests.**
  - `Undo after leaving the viewer restores without navigating`: in the timeline block, make `/photos/b` a document. Then `await v.router.navigateByUrl('/')`, which destroys the viewer, then `v.choice.next(0)` and settle. Expect `setKind` last called with `(['b'], 'photo')`, `timeline.load` called, and `router.url` equal to `'/'`.
  - The same for Delete: remove `/photos/b`, navigate to `/`, then `v.undo.next()`. Expect `restoreAssets(['b'])` called and the url to stay `'/'`.
  - The existing "Undo brings it back" tests, run while the viewer is open, stay green.

- [ ] **Step 2: Run them and check they fail.** Run `cd apps/web && pnpm exec ng test --watch=false --filter='ViewerPage'`. Expected: the two new tests fail, because the url becomes `/photos/b`.

- [ ] **Step 3: Implement the flag.** Add `alive` as described under **Files**.

- [ ] **Step 4: Run the tests and check they pass.** Run the same command. Expected: they pass.

- [ ] **Step 5: Commit.** `fix(web): viewer Undo stays where the user is`.

---

### Task 5: Web: Tags page

**Files:**
- Modify: `libs/web/features/documents/src/data-access/documents-api.ts`:
  - `renameTag(from: string, to: string): Promise<TagRenameResult>`, which posts to `/api/v1/documents/tags/rename`;
  - `tagsResource()`, an `httpResource<DocumentTagList>` on `/api/v1/documents/tags` with `defaultValue: { tags: [] }`, modelled on `peopleResource()`.
- Modify: `libs/web/features/documents/src/data-access/errors.ts`: add `TAG_NOT_FOUND` to `KNOWN` and to the `t(...)` comment.
- Create: `libs/web/features/documents/src/feature/tags.page.{ts,html,scss}`, modelled on `PeoplePage`: a back link, a title, the error, empty and list states, and inline rename for `*skCan="['asset','create']"`.
- Create: `libs/web/features/documents/src/ui/confirm-tag-merge.dialog.{ts,html}`, modelled on `ConfirmPersonDeleteDialog`. Its data is `{ from: string; into: string; count: number }`, and it closes with `true` on confirm.
- Modify: `documents.routes.ts` (`TAGS_ROUTES`, guarded like `PEOPLE_ROUTES`), `feature/index.ts`, `src/index.ts`, and `apps/web/src/app/app.routes.ts` (path `tags`).
- Modify: `documents.page.html`: a "Tags" link next to People (`routerLink="/tags"`, `data-test="documents-tags-link"`, icon `label`).
- Modify: `apps/web/src/i18n/documents/en.json` and `ru.json`, keys under `documents.tagsPage`:
  - `title`: "Tags" / «Теги»;
  - `count`: plural "# document(s)" / «# документ(а/ов)»;
  - `rename`: "Rename {name}" / «Переименовать {name}»;
  - `name`: "Tag" / «Тег»;
  - `save`: "Save" / «Сохранить»;
  - `loadError`: "Could not load the tags." / «Не удалось загрузить теги.»;
  - `empty.title`: "No tags yet" / «Тегов пока нет»;
  - `empty.text`: "Add tags to documents to find them faster." / «Добавьте документам теги, чтобы быстрее их находить.»;
  - `merge.title`: "Merge into «{into}»?" / «Объединить с «{into}»?»;
  - `merge.text`: "{count, plural, …} tagged «{from}» will be tagged «{into}» instead." / «… с тегом «{from}» получат тег «{into}».»;
  - `merge.confirm`: "Merge" / «Объединить»;
  - `documents.errors.TAG_NOT_FOUND`: "This tag is gone. The list is refreshed." / «Этого тега больше нет. Список обновлён.»
- Test: `libs/web/features/documents/src/feature/tags.page.spec.ts`. Add a `documents.page.spec.ts` case for the link.

**Interfaces:**
- Consumes: `TagRename` and `TagRenameResult` from `@swarm-keeper/api-client` (Task 1).
- Produces: `TAGS_ROUTES: Routes`, exported from `@swarm-keeper/feature-documents`.
- Deviation from the design: the design says "a Rename dialog", but rename is inline like People. The merge confirmation is the dialog.

- [ ] **Step 1: Write the failing tests** (`tags.page.spec.ts`, set up like `people.page.spec.ts` with `DocumentsApi` faked; render through `HttpTestingController` or a faked resource, matching that spec).
  - `lists tags with counts`: two rows, with the text `Паспорт` and `2 documents`.
  - `renames a tag in place`: click `tag-rename`, type `Паспорт РФ`, then submit. `renameTag` is called with `('Паспорт', 'Паспорт РФ')` and the list reloads.
  - `asks before merging into another tag and sends its spelling`: tags `Паспорт` and `паспорта`. Rename `паспорта` to `ПАСПОРТ`; the merge dialog opens with `{ from: 'паспорта', into: 'Паспорт', count: 1 }`. On confirm, `renameTag('паспорта', 'Паспорт')`. On cancel, no call.
  - `a case-only rename does not ask`: `паспорт` → `Паспорт` calls `renameTag` directly.
  - `a viewer sees no rename buttons`.
  - `shows the error and reloads on TAG_NOT_FOUND`.
  - `has no literal text in its template`, using the feature's `literalText` helper.
  - `documents.page.spec.ts`: `links to Tags`, so that `[data-test="documents-tags-link"]` has `href` `/tags`.

- [ ] **Step 2: Run them and check they fail.** Run `cd apps/web && pnpm exec ng test --watch=false --filter='TagsPage|DocumentsPage'`. Expected: they fail.

- [ ] **Step 3: Implement.** Save compares lower-case names: another listed tag with the same `toLowerCase()` means a merge, confirmed, sending that tag's `name` as `to`. Otherwise it sends the trimmed typed name. `canSave` follows `PeoplePage` with a limit of 100 characters.

- [ ] **Step 4: Run the tests and check they pass.** Run the same command, then `pnpm lint` for the i18n keys and Sheriff. Expected: they pass.

- [ ] **Step 5: Commit.** `feat(web): Tags page renames and merges tags`.

---

### Task 6: E2E, docs, and UI check

**Files:**
- Modify: `apps/web-e2e/tests/documents.spec.ts`.
- Modify: `docs/architecture/frontend.md` (`/tags`, PDFs from any upload go to Documents, skipped reasons) and `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (an A8a+ row and section before A8b, namesakes as their own step, A8b waiting on A8a+).

- [ ] **Step 1: Write the e2e tests** (en and ru, both projects):
  - `a PDF picked with the header Upload goes to Documents`: `setInputFiles` on `hook('upload-input')` with `uniquePdf(tag)` and a `.txt` file. The end-of-run message contains the localised "skipped" text, and Documents shows a card titled `scan`.
  - `renaming a tag into another merges them`: upload two PDFs and tag them `A-<tag>` and `B-<tag>` through the document page. On `/tags`, rename `B-<tag>` to `a-<tag>` and confirm the merge. Then `/documents` shows one chip, `A-<tag>`, and filtering by it lists two cards.

- [ ] **Step 2: Run them and check they pass.** Run `pnpm e2e`. Expected: every scenario passes in `chromium-en` and `chromium-ru`.

- [ ] **Step 3: Update the docs.** Edit `frontend.md` and the roadmap as listed under **Files**.

- [ ] **Step 4: Run the whole check.** Run `pnpm lint && pnpm typecheck && pnpm test && pnpm build`. Expected: everything passes.

- [ ] **Step 5: Check the UI against CLAUDE.md, at 1440 and 375 px, in en and ru:**
  - `/tags`: empty, list, rename in place (long name, validation), the merge dialog, and the load error;
  - `/documents` with the Tags link in the header row;
  - the two-action end-of-run message;
  - the skipped message.

  Fix what the screenshots show, and repeat until the screenshots are clean.

- [ ] **Step 6: Commit.** `test(e2e): PDF from the header and tag merge` and `docs: A8a+ documents polish`.
