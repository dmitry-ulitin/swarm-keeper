# Photo Descriptions and Tags Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Photos and videos get a description and tags, written in the viewer or, for tags, on many photos at once, and the photos page can be filtered by tag.

**Architecture:** `asset.description` is a new column; tags reuse `tag` and `asset_tag`. A new API module `tags` owns everything about tags on any asset, and `documents` uses it. In the web app one root service, `TagEdits`, sends changes in order and tells the timeline, album and viewer stores what changed, as `FavoriteMarks` does. The filter gets one more entry in `timeline-filter.ts`.

**Tech Stack:** NestJS, Kysely, PostgreSQL; Angular 22 signals, NgRx SignalStore, Material, Transloco; Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-28-photo-tags-design.md`

## Global Constraints

- Additive to `/api/v1`. After a route or schema change: `pnpm openapi && pnpm api-client:build`, both files committed, new types exported by hand from `libs/web/api-client/src/index.ts`.
- Description: up to 2000 characters. Tags: 1–100 characters, up to 20 on a photo, matched in any case, each link with its own spelling. Up to 10 tags in the filter, all required. 1–500 ids per request, all or nothing.
- Rights: the owner of their own (`asset:update`), `asset:create` on a family photo, nobody else on a private one. Routes take `asset:read` and the service decides, as documents do.
- Every read and write goes through `visibleAssets`. No answer, count, suggestion or error tells of a tag on someone else's private photo.
- A changed photo gets `updated_at` and an `asset.update { fields }` audit event (`['description']` or `['tags']`, never the words) in the same transaction; an unchanged one gets neither.
- Errors: `404 NOT_FOUND { id }`, `403 FORBIDDEN { id }`, `409 TOO_MANY_TAGS { id }`, `400 INVALID_REQUEST { field }`.
- Names already inside files are neither read nor shown.
- Layers (Sheriff): `data-access` may not import `web-ui`; a feature's `ui` imports neither `web-core`, `data-access` nor the API client; features never import each other.
- Tokens only; both size modes and themes; en and ru; no `::ng-deep`, `!important`, `.mat-mdc-*`. A text key is added in the task that uses it (`pnpm i18n:check` refuses unused ones).
- Every task ends with `pnpm lint && pnpm typecheck` clean before its commit. Commits end with the attribution lines of the session.

Paths below: `api/` is `apps/api/src/modules/`, `gallery/` is `libs/web/features/gallery/src/`, `docs-web/` is `libs/web/features/documents/src/`. Run API specs with `pnpm --filter @swarm-keeper/api test <name>`, web specs with `pnpm --filter @swarm-keeper/web test` (`pnpm infra:up` first).

## Review Focus

1. A NUL character in pasted text or as `%00` in an address: PostgreSQL cannot store it. Expect `400`, never `500`. (Tasks 1, 2, 3)
2. A tag with a comma, `&`, `+`, `#`, `%` or an emoji: pressing it opens exactly its photos, and a reload keeps the filter. (Tasks 5, 9)
3. Leaving with a changed description by the browser's Back, by closing Information, by Delete or by switching the family: asked first, or the text is still there. (Task 7)
4. A tag changed and the next photo opened before the answer comes: the change lands on the photo it was made on, and shows when one pages back. (Task 6)
5. A tag typed in the dialog but not confirmed with Enter when Save is pressed: it is added, not lost. (Task 8)

---

### Task 1: The description, on the server

**Files:**
- Create: `apps/api/migrations/<stamp>_asset_description.ts` (`pnpm db:new asset_description`), `api/assets/{parse-text,describe-rights,tag-names,description.service}.ts`
- Modify: `api/assets/{assets.controller,assets.module,details.service,index,openapi}.ts`, `api/documents/{rights,document-input,documents.service}.ts`, `api/exports/sidecar.ts`; regenerated `database/schema.ts`, `openapi.json`, API client
- Test: `api/assets/description.spec.ts` (new), `api/assets/details.spec.ts`, `api/exports/sidecar.spec.ts`

**Interfaces — Produces:**

```ts
// parse-text.ts: moved from document-input.ts, and refuses '\u0000' too
export function parseText(value: unknown, max: number, field: string): string;
// describe-rights.ts: the rule of documents/rights.ts, which now extends and calls these
export interface DescribeRights { create: boolean; updateOwn: boolean }
export function describeRights(trx: Transaction<DB>, ctx: FamilyContext): Promise<DescribeRights>;
export function mayDescribe(ctx: FamilyContext, rights: DescribeRights, asset: { ownerId: string | null; visibility: string }): boolean;
// tag-names.ts: the correlated subquery DocumentsService has now, ordered by lower(name)
export const tagNames: RawBuilder<string[]>;
// description.service.ts
export const MAX_DESCRIPTION = 2000;
export function parseDescription(body: unknown): string | null; // trimmed, \r\n → \n, '' → null
class DescriptionService { set(ctx: FamilyContext, id: string, text: string | null): Promise<AssetDetails> }
// AssetDetails gains
description: string | null; tags: string[]; canDescribe: boolean;
// Sidecar gains
description: string | null;
```

- [ ] **Step 1: Write the failing tests.** `description.spec.ts`, on `peopleKit` and `startArchiveApp` as `favorite.spec.ts` does:

```ts
it('describes, changes and clears; the answer is the details', ...);
// '  Дед чинит лодку\r\nна Волге ' → description 'Дед чинит лодку\nна Волге'; then ''→ null; then null → null
it.each(['owner', 'admin', 'member'])('as %s describes another’s family photo', ...); // 200, canDescribe true
it('a viewer is refused: 403 FORBIDDEN { id }, and canDescribe is false', ...);
it('another’s private photo, a deleted one, a document, another family’s: 404 NOT_FOUND { id }', ...);
it('takes 2000 characters; 2001, a number, a body without description and "a\u0000b" are 400 { field: "description" }', ...);
it('bumps updated_at and writes asset.update { fields: ["description"] }; the same text again does neither', ...);
it('is kept when the photo becomes a document and back, and when it is trashed and restored', ...);
it('made private by its owner, keeps what another member wrote', ...);
```

  In `details.spec.ts`: a seeded photo has `description: null, tags: [], canDescribe: true`. In `sidecar.spec.ts`: the description is in the JSON, `null` without one.
- [ ] **Step 2: Run** the three specs. Expected: FAIL.
- [ ] **Step 3: Implement.** Migration: `alter table asset add column description text`; then `pnpm db:migrate && pnpm db:types`. Route `PATCH /assets/:id`, `operationId: 'describeAsset'`, body schema `AssetPatch`; the row is locked `forUpdate` like `DocumentsService.find`. `documents.service.ts` takes `tagNames` in place of its own subquery.
- [ ] **Step 4: Run** the three specs, `documents.spec.ts` and `archive-tables.spec.ts`. Expected: PASS. Regenerate the spec and the client.
- [ ] **Step 5: Commit** `feat(api): photos and videos have a description`.

---

### Task 2: Tags on any asset, on the server

**Files:**
- Create: `api/tags/{index,tags.module,tags.controller,tags.service,tag-input,links,openapi,testing}.ts`
- Modify: `api/documents/{links,document-input,documents.service,documents.controller,documents.module,openapi}.ts`, `apps/api/src/{app.module,index}.ts`, `apps/api/src/openapi/openapi.ts`, client
- Test: `api/tags/tags.spec.ts` (new), `api/documents/documents.spec.ts` (unchanged, must pass)

**Interfaces:**
- Consumes: `parseText`, `describeRights`, `mayDescribe`, `visibleAssets`, `parseIds` (Task 1 and `assets`).
- Produces:

```ts
// tag-input.ts
export const MAX_TAG = 100; export const MAX_TAGS = 20;
export function parseTagNames(value: unknown, field: string): string[]; // parseTags of document-input.ts, moved
export function parseTagRename(body: unknown): { from: string; to: string }; // moved
export function parseTagChange(body: unknown): { ids: string[]; add: string[]; remove: string[] };
// links.ts: setTags and moveTag, moved as they are (setPeople stays), and
export function renameTag(trx: Transaction<DB>, ctx: FamilyContext, kinds: readonly AssetKind[], names: { from: string; to: string }): Promise<{ name: string; photos: number; documents: number }>;
```

| Route | operationId | Answer (schema) |
| --- | --- | --- |
| `GET /tags` | `listTags` | `TagList { tags: { name, photos, documents }[] }` |
| `POST /tags/rename` | `renameTag` | `TagsRenameResult { name, photos, documents }` |
| `POST /assets/tags` (200) | `changeAssetTags` | `TagChangeResult { added: { name, ids }[], removed: { name, ids }[] }`; body `TagChangeInput` |
| `POST /assets/tags/counts` (200) | `countAssetTags` | `TagCounts { tags: { name, count }[] }`; body `IdsInput` |

- [ ] **Step 1: Write the failing tests** in `tags.spec.ts`:

```ts
it('adds and removes in one request, on photos and videos, and says what changed for whom', ...);
// a: ['Дача'], b: ['дача', 'Волга'], c: [] ; add ['Лето'], remove ['ДАЧА']
// → added [{ name: 'Лето', ids: [a, b, c] }], removed [{ name: 'Дача', ids: [a] }, { name: 'дача', ids: [b] }]
it('a tag already there keeps its spelling and is not told as added', ...);
it('the answer is enough to put every photo back as it was', ...);
it('nothing changed: empty lists, no audit event, updated_at as it was', ...);
it('each changed photo gets one asset.update { fields: ["tags"] }', ...);
it('takes 20 tags; the 21st is 409 TOO_MANY_TAGS { id } and nothing changes on any photo', ...); // counted after the removals
it('one id unseen, deleted, a document or another family’s: 404 { id }; a viewer: 403 { id }; nothing changes', ...);
it('500 ids pass; 501, no names at all, 21 names, a name in both lists in another case, "a\u0000b" are 400', ...);
it('two members adding different tags to one photo at once: it has both', ...); // Promise.all
it('names only the database folds together are one tag', ...); // 'İstanbul', 'istanbul'
it('counts tags over the ids the caller sees and leaves out the rest without an error', ...);
it('GET /tags counts photos with videos, and documents, most used first; a trashed one is not counted', ...);
it('a tag only on someone’s private photo is in no list or count, and renaming it is 404 TAG_NOT_FOUND', ...);
it('renames over photos and documents, merges, and leaves another’s private photo its tag', ...);
it('POST /documents/tags/rename still changes documents only', ...);
it('a photo made a document takes its tags along, and back', ...);
```

- [ ] **Step 2: Run** `tags.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `documents` imports from `tags`, never the reverse. `POST /assets/tags`: lock the visible photos `order by asset.id for update`; create the missing `add` names as `setTags` does; from there on compare tag ids, never names lowercased in JS. `renameTag` is the body of `DocumentsService.renameTag` with the kinds as a parameter; its audit `count` is the sum. `/documents/tags/rename` calls it with `['document']`, answers `{ name, count }` as before, and is `deprecated: true` in its `@ApiOperation`.
- [ ] **Step 4: Run** `tags`, `documents`, `search` and `text-search` specs. Expected: PASS. Regenerate the spec and the client.
- [ ] **Step 5: Commit** `feat(api): tags on photos and videos, many at once`.

---

### Task 3: The filter by tag, on the server, and its speed

**Files:**
- Modify: `api/assets/timeline-filter.ts`, `apps/api/src/{demo-plan,demo-archive}.ts`, client; a migration only if the limits need an index
- Test: `api/assets/{timeline,timeline-covers,details}.spec.ts`, `apps/api/src/demo-plan.spec.ts`

**Interfaces — Produces:** `TimelineFilter.tag: string[]`; query parameter `tag`, repeated, on `/timeline`, `/timeline/summary`, `/timeline/covers`, `/assets/:id/neighbors`. `DemoItem.tags: string[]`, `DemoItem.description: string | null`.

- [ ] **Step 1: Write the failing tests:**

```ts
it('tag, in any case, gives the photos and videos with it; two give those with both', ...); // timeline, summary counts equal the pages
it('tag combines with person, kind, favorite and owner', ...);
it('covers and neighbours follow tag', ...);
it('a tag nobody has, or only another’s private photo has: nothing, 200', ...);
it('11 tags, an empty one, 101 characters, tag[]=x and tag=%00 are 400 { field: "tag" }', ...);
// demo-plan.spec.ts
it('tags 35% with one to three of 30 tags and describes 10%, and leaves the rest as it was', ...);
```

- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.** `parseTags(query)` mirrors `parsePeople`, with `parseText`. The condition looks the tag up by the unique index on `(family_id, lower(name))` and then `asset_tag` by its primary key. `demoPlan` takes tags from a random stream of its own, as `stars` does.
- [ ] **Step 4: Run** the specs. Expected: PASS. Regenerate the spec and the client.
- [ ] **Step 5: Measure** on `pnpm db:demo --count 50000` in a database of its own (`swarm_keeper_bench`: created, migrated and seeded for this, `DATABASE_URL` and `DATABASE_OWNER_URL` pointing at it), never in `swarm_keeper`, which holds the owner's photos: the three requests with the commonest tag, with two tags, and with none before and after this branch; five runs each. Expected: each with a tag under 300 ms, none noticeably slower. If not, add the index the plan of the query asks for. Write the numbers in the commit message. Then drop that database and delete the objects of its family from the dev bucket, and nothing else there.
- [ ] **Step 6: Commit** `feat(api): the timeline filtered by tags`.

---

### Task 4: Shared web pieces: the API, the field, the Tags page

**Files:**
- Create: `libs/web/core/src/tags/tags-api.ts`, `libs/web/ui/src/tags/{tags.ts,tag-field.ts,tag-field.html,tag-field.scss}`
- Modify: `index.ts` of both libraries; `docs-web/ui/{links,tag-input,index}.ts`, `docs-web/data-access/{documents-api,index}.ts`, `docs-web/feature/{document.page,tags.page}.{ts,html}`, `docs-web/ui/confirm-tag-merge.dialog.{ts,html}`; `apps/web/src/i18n/{en,ru}.json`, `documents/{en,ru}.json`
- Test: `tags-api.spec.ts`, `tags.spec.ts`, `tag-field.spec.ts` beside the sources; `docs-web/feature/{tags.page,document.page,chip-inputs}.spec.ts`

**Interfaces — Produces:**

```ts
// web-core
class TagsApi {
  list(): Promise<TagList>;
  counts(ids: readonly string[]): Promise<TagCounts>;
  change(ids: readonly string[], change: { add: readonly string[]; remove: readonly string[] }): Promise<TagChangeResult>;
  rename(from: string, to: string): Promise<TagsRenameResult>;
}
export function allTagsResource(): HttpResourceRef<TagList>; // GET /api/v1/tags
// web-ui
export const MAX_TAG = 100; export const MAX_TAGS = 20;
export const sameTag: (a: string, b: string) => boolean;
export function addTag(tags: string[], raw: string): string[]; // moved from docs-web/ui/links.ts
export function suggestTags(all: readonly string[], chosen: readonly string[], typed: string): string[]; // at most 8, as TagInput has now
/** One field to add tags with: Enter, a comma or a pick from the list emits. */
class TagField { // sk-tag-field
  suggestions = input.required<readonly string[]>();
  chosen = input.required<readonly string[]>();
  full = input(false); // disabled, says "20 tags at most"
  picked = output<string>();
  /** What is typed and not picked yet, trimmed, and clears it; '' when nothing. */
  take(): string;
  focus(): void;
}
```

Texts, root scope: `tags.add` Add a tag / Добавить тег; `tags.full` 20 tags at most / Не больше 20 тегов. `documents.tagsPage`: `photos` `{count, plural, one {# photo or video} other {# photos and videos}}` / `{count, plural, other {Фото и видео: #}}`; `documents` takes over `count`; `backToPhotos` Photos / Фото; the empty text and the merge text speak of photos and documents.

- [ ] **Step 1: Write the failing tests:**

```ts
// tag-field.spec.ts
it('Enter and a comma emit the trimmed text and clear the field; an empty one emits nothing', ...);
it('offers tags in use that are not chosen, in any case, most used first', ...);
it('Escape closes the list first, and only then reaches the page', ...);
it('take() gives what was typed and not entered', ...);
it('full: disabled, with its reason as the placeholder', ...);
// tags.page.spec.ts
it('shows both counts; a zero one is left out', ...);
it('a count of photos leads to /?tag=<name>, of documents to /documents?tag=<name>', ...); // 'Дача, лето & Co' too
it('renames through /api/v1/tags/rename; the merge dialog counts photos and documents', ...);
it('opened from the photos (navigation state { from: "photos" }) goes back there, else to Documents', ...);
// document.page.spec.ts
it('suggests tags used on photos too', ...);
```

- [ ] **Step 2: Run** the web specs. Expected: the new ones FAIL.
- [ ] **Step 3: Implement.** `TagInput` keeps its chip grid and takes `addTag` and `suggestTags` from web-ui; the web app no longer calls `/documents/tags/rename`. Documents' own filter keeps `/documents/tags`.
- [ ] **Step 4: Run** the web specs and `pnpm i18n:check`. Expected: PASS.
- [ ] **Step 5: Look** at `/tags` per "UI verification" in CLAUDE.md: empty, filled, renaming, merging, a 100-character tag. Fix what is wrong.
- [ ] **Step 6: Commit** `feat(web): one Tags page for photos and documents`.

---

### Task 5: The condition in the filter

**Files:**
- Create: `gallery/ui/{pick-rows.ts,tags-filter.ts,tags-filter.html,tags-filter.scss}`
- Modify: `gallery/data-access/{timeline-filter,index}.ts`, `gallery/feature/{photos-filter,photos-heading}.ts`, `gallery/ui/{people-filter,filter-panel,filter-button,filter-chips,index}.{ts,html}`; gallery texts
- Test: `gallery/data-access/timeline-filter.spec.ts`, `gallery/feature/{tags-filter,filter-button,timeline.page,overview.page}.spec.ts`; `people-filter.spec.ts` unchanged, must pass

**Interfaces:**
- Consumes: `TagsApi.list` (Task 4), the `tag` parameter (Task 3).
- Produces:

```ts
// timeline-filter.ts
TimelineFilter.tag: readonly string[]; // NO_FILTER.tag = []
FilterQuery.tag?: readonly string[];
export const MAX_FILTER_TAGS = 10;
export type ChoiceKey = Exclude<FilterKey, 'person' | 'tag'>;
export function filterParams(filter: TimelineFilter): Record<FilterKey, string | string[] | null>; // tag: string[] or null
/** Whether all the tags `asked` for are among `has`, in any case. */
export function allTagged(asked: readonly string[], has: readonly string[]): boolean;
// ui
export interface TagsChoice { list: readonly { name: string; photos: number }[] | null; failed: boolean; max: number }
// PhotosFilter
readonly tags: Signal<TagsChoice>; readTags(): Promise<void>; toggleTag(name: string): void;
```

| Key (`gallery.filter.`) | en | ru |
| --- | --- | --- |
| `tag.title` | Tags | Теги |
| `tag.search` | Find a tag | Найти тег |
| `tag.together` | Photos that have all of them | Фото, у которых есть все эти теги |
| `tag.most` | At most {count} tags | Не больше {count} тегов |
| `tag.nobody` | No such tag | Такого тега нет |
| `tag.failed` | Couldn't load the tags. | Не удалось загрузить теги. |
| `tag.manage` | All tags | Все теги |

- [ ] **Step 1: Write the failing tests:**

```ts
// timeline-filter.spec.ts
it('tag repeats in the address, one value per tag, commas kept', ...); // ?tag=Дача,+лето&tag=C%2B%2B → ['Дача, лето', 'C++']
it('drops a second spelling, empty and too long tags, and more than 10', ...);
it('the same tags in another order or case are the same filter', ...);
// tags-filter.spec.ts
it('offers eight tags on photos, most used first, and finds the rest', ...); // photos: 0 is not offered
it('chosen tags come first, stay in place when let go, and show even if nobody has them', ...);
it('at ten the others cannot be chosen, and it says so', ...);
it('no tags on photos and none chosen: no section', ...);
it('All tags leads to /tags with the state { from: "photos" }', ...);
// timeline.page.spec.ts
it('?tag= asks all requests for it, shows a chip with its name, and the chip takes it off', ...);
// round trip through the real router for ['a,b', 'R&D', 'C++', '#1', '50%', '👶']: the request carries the same names
```

- [ ] **Step 2: Run** the web specs. Expected: the new ones FAIL.
- [ ] **Step 3: Implement.** Move what `PeopleFilter` does about order, search, the first eight and the limit into `PickRows` in `pick-rows.ts`, over options `{ id: string; name: string; count: number }`; both filters use it. A tag's id is its name in lower case. The section comes after People. `(opened)` in `photos-heading.ts` reads both lists.
- [ ] **Step 4: Run** the web specs. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the photos page filtered by tags`.

---

### Task 6: Changes of tags reach every store

**Files:**
- Create: `gallery/data-access/tag-edits.ts`
- Modify: `gallery/data-access/{timeline.store,album.store,viewer.store,viewer-api,index}.ts`
- Test: `gallery/data-access/{tag-edits,timeline.store,album.store,viewer.store}.spec.ts`

**Interfaces:**
- Consumes: `TagsApi.change`; `chunks`, `goneId`, `MAX_IDS`; `allTagged`.
- Produces:

```ts
export interface TagChange { add: readonly string[]; remove: readonly string[] }
/** What the server did. `gone`: photos that are there no more. */
export interface TagsChanged extends TagChangeResult { gone: readonly string[] }
export interface TagOutcome {
  changes: TagsChanged[];
  /** Photos not changed because a request failed. */
  left: string[];
  failure: 'TOO_MANY_TAGS' | 'FAILED' | null;
}
@Injectable({ providedIn: 'root' }) class TagEdits {
  listen(listener: (change: TagsChanged) => void): void; // until the injection context is destroyed
  /** One request at a time over all calls, MAX_IDS each. Never rejects. */
  change(ids: readonly string[], change: TagChange): Promise<TagOutcome>;
  /** Puts back the tags every photo had. False when some could not be. */
  undo(changes: readonly TagsChanged[]): Promise<boolean>;
}
// TimelineStore and AlbumStore
unselect(ids: readonly string[]): void;
// ViewerStore
/** PATCH /assets/:id for the photo `id`, shown or not. Rejects on failure. */
describe(id: string, text: string | null): Promise<void>;
```

`undo` first removes the added names, then adds the removed ones, one request per name and up to 500 ids: so no photo passes 20 on the way.

| Told | Timeline without `tag` | Timeline under `tag` | Album | Viewer |
| --- | --- | --- | --- | --- |
| a tag of the filter removed | nothing | `removeLocally`, `refreshSummary` | nothing | patch details, read neighbours again |
| a tag of the filter added | nothing | `load` | nothing | the same |
| another tag | nothing | nothing | nothing | patch details |
| `gone` | `removeLocally`, `refreshSummary` | the same | `drop` | `missing` if it is the one shown |

- [ ] **Step 1: Write the failing tests:**

```ts
// tag-edits.spec.ts, a TagsApi whose answers the test releases
it('add then remove on one photo: two requests in order, the second after the first answered', ...);
it('501 ids: two requests; the second fails: the first is told, left has one id, failure FAILED', ...);
it('409 TOO_MANY_TAGS stops there with that failure', ...);
it('a photo gone meanwhile is told as gone and the others are sent again', ...);
it('undo gives back each photo its own tags and spellings, over 501 photos', ...);
// timeline.store.spec.ts
it('under a tag, a photo that lost it leaves at once and Undo brings it back; without one nothing is read', ...);
it('unselect lets go of those and keeps the rest', ...); // album.store.spec.ts too
// viewer.store.spec.ts
it('the shown photo’s tags follow, sorted, in the spelling given', ...);
it('a change answered after paging on lands on the photo it was made on, and shows on paging back', ...);
it('describe answered after paging on does not touch the photo now shown', ...);
it('landing gives way to the next photo once a tag of the filter is gone', ...);
it('a video still being transcoded keeps the description and tags on the screen when it is asked again', ...);
```

- [ ] **Step 2: Run** the web specs. Expected: the new ones FAIL.
- [ ] **Step 3: Implement.** `describe` merges only `description` into the details, so a star on its way is not lost.
- [ ] **Step 4: Run** the web specs. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): changes of tags reach every store`.

---

### Task 7: The description and tags in the viewer

**Files:**
- Create: `gallery/ui/{photo-description,photo-tags,leave-description.dialog}.{ts,html}` and their `.scss`, `gallery/feature/photo-tagging.ts`
- Modify: `gallery/feature/{viewer.page.ts,viewer.page.html,gallery.routes.ts}`, `gallery/ui/index.ts`; gallery texts
- Test: `gallery/feature/{photo-description,photo-tags,photo-tagging,viewer.page}.spec.ts`

**Interfaces:**
- Consumes: `ViewerStore.describe`, `TagEdits`, `TagField`, `UnsavedChanges`, `keepUnsaved`, `MayLeave`, `TagsApi.list`.
- Produces:

```ts
class PhotoDescription { // sk-photo-description
  text = input.required<string | null>(); canEdit = input(false); busy = input(false);
  /** What is being typed; null: not being edited. The page holds it, so it outlives the panel. */
  draft = model<string | null>(null);
  saved = output<string | null>(); // trimmed, '' → null
  escaped = output<void>();
}
class PhotoTags { // sk-photo-tags
  tags = input.required<readonly string[]>(); canEdit = input(false); suggestions = input<readonly string[]>([]);
  added = output<string>(); removed = output<string>(); opening = output<void>(); // the field opens: read suggestions
}
@Injectable({ providedIn: 'root' }) class PhotoTagging {
  /** Changes one photo's tags; says so when it fails, and offers Undo when `offerUndo`. */
  one(id: string, change: TagChange, offerUndo: boolean): Promise<void>;
}
class ViewerPage implements MayLeave
```

| Key (`gallery.`) | en | ru |
| --- | --- | --- |
| `viewer.description.title` | Description | Описание |
| `viewer.description.add` | Add a description | Добавить описание |
| `viewer.description.edit` | Edit the description | Изменить описание |
| `viewer.description.save` / `.cancel` | Save / Cancel | Сохранить / Отмена |
| `viewer.description.tooLong` | At most {max} characters | Не больше {max} знаков |
| `viewer.description.failed` | Couldn't save the description. Try again | Не удалось сохранить описание. Попробуйте ещё раз |
| `viewer.description.leave` | Leave without saving? | Уйти без сохранения? |
| `viewer.description.leaveText` | The description you typed will be lost. | Набранное описание пропадёт. |
| `viewer.description.stay` / `.go` | Stay / Leave | Остаться / Уйти |
| `viewer.tags.title` | Tags | Теги |
| `viewer.tags.remove` | Remove the tag {name} | Убрать тег {name} |
| `tagging.saved` | {count, plural, one {Tags changed on # photo} other {Tags changed on # photos}} | Теги изменены, фото: {count} |
| `tagging.full` | A photo can have at most 20 tags | У фото может быть не больше 20 тегов |
| `tagging.failed` | Couldn't change the tags. Try again | Не удалось изменить теги. Попробуйте ещё раз |
| `tagging.undoFailed` | Couldn't bring the tags back | Не удалось вернуть теги |

- [ ] **Step 1: Write the failing tests:**

```ts
// photo-description.spec.ts
it('shows line breaks and plain text: "<b>x</b>" is read as typed', ...);
it('nothing there and no right to write: nothing in the DOM; with the right: Add a description', ...);
it('Save gives the trimmed text, an emptied field null; over 2000 characters Save is off and says why', ...);
// photo-tags.spec.ts
it('a tag is a link to /?tag=<name> alone, whatever filter the viewer is under', ...);
it('without the right: links only; without tags too: nothing in the DOM', ...);
it('the cross removes, the field adds; after a removal the focus goes to the next tag, else to + tag', ...);
// viewer.page.spec.ts
it('saves the description and shows it; a failure keeps the field and its text', ...);
it('arrows, F and Delete in the fields do not reach the viewer; Escape leaves the field, not the viewer', ...);
it.each(['next photo', 'close', 'browser Back', 'Delete', 'a tag'])('with changed text %s asks first; Stay keeps photo and text', ...);
it('closing Information keeps the text for when it opens again', ...);
it('unchanged text asks nothing', ...);
it('under a tag, removing it keeps the photo on the screen and offers Undo; Next goes on', ...);
it('another photo opened before the answer: the message and Undo are about the first one', ...);
```

- [ ] **Step 2: Run** the web specs. Expected: the new ones FAIL.
- [ ] **Step 3: Implement.** Both go into `sk-info-panel`'s content before `sk-photo-people`, for photos and videos alike. `canDeactivate: [keepUnsaved]` on both `photos/:id` routes covers paging, closing, Back and the links (the guard runs when `:id` changes); `UnsavedChanges.hold(this)` covers the family switch and signing out, a `beforeunload` listener the tab, as in `card-form.page.ts`. `remove`, `makeDocument` and `removeFromAlbum` ask `mayLeave()` before they act, and drop the draft on yes. Escape on changed text asks the same question. The draft is dropped when another photo is shown.
- [ ] **Step 4: Run** the web specs and `pnpm i18n:check`. Expected: PASS.
- [ ] **Step 5: Look** at the panel at 1440 and 375, light and dark, compact and large: empty, filled, being edited, 2000 characters, 20 tags, a 100-character tag, the suggestions open, the question, a viewer's view. Fix what is wrong.
- [ ] **Step 6: Commit** `feat(web): describe and tag a photo in the viewer`.

---

### Task 8: Tags of many photos at once

**Files:**
- Create: `gallery/ui/tags.dialog.{ts,html,scss}`
- Modify: `gallery/feature/photo-tagging.ts`, `gallery/ui/{selection-bar.ts,selection-bar.html,index.ts}`, `gallery/feature/{timeline,album}.page.{ts,html}`; gallery texts
- Test: `gallery/feature/{tags.dialog,photo-tagging,selection-bar,timeline.page,album.page}.spec.ts`

**Interfaces:**
- Consumes: `TagsApi.counts`, `TagEdits`, `TagField.take`, `unselect`, `MAX_TAGS`.
- Produces:

```ts
export interface TagsDialogData { count: number; tags: readonly { name: string; count: number }[]; suggestions: readonly string[] }
export type TagsDialogResult = { add: string[]; remove: string[] } | undefined;
// SelectionBar: canTag = input(false); tag = output<void>(); in More, after favorites, icon `label`, data-test selection-tags
// PhotoTagging
/** The dialog, the change, its message with Undo. The ids that are done with; [] when cancelled. */
selection(ids: readonly string[]): Promise<string[]>;
```

| Key (`gallery.`) | en | ru |
| --- | --- | --- |
| `selection.tags` | Tags | Теги |
| `tagsDialog.title` | {count, plural, one {Tags of # photo} other {Tags of # photos}} | Теги, фото: {count} |
| `tagsDialog.all` | on all | у всех |
| `tagsDialog.some` | on {count} of {total} | у {count} из {total} |
| `tagsDialog.willAdd` / `.willRemove` | will be on all / will be removed | будет у всех / будет снят |
| `tagsDialog.add` / `.remove` / `.keep` | Put {name} on all / Take {name} off all / Leave {name} as it is | Поставить {name} всем / Снять {name} у всех / Оставить {name} как есть |
| `tagsDialog.limit` | At most 20 tags at a time | Не больше 20 тегов за раз |
| `tagsDialog.save` / `.cancel` | Save / Cancel | Сохранить / Отмена |

- [ ] **Step 1: Write the failing tests:**

```ts
// tags.dialog.spec.ts
it('lists the tags, most used first: on all, on 12 of 48; the plus only where some lack it', ...);
it('cross, plus and Leave as it is; Save gives only what was touched', ...);
it('typing a tag that is listed puts it on all instead of listing it twice, in any case', ...);
it('a tag typed and not entered is added by Save', ...);
it('Save is off until something is touched or typed; at 20 added or 20 removed no more are taken', ...);
// photo-tagging.spec.ts
it('adds up the counts of 501 photos over two requests, in any case', ...);
it('says how many changed and offers Undo; Undo puts everything back', ...);
it('partly failed: Undo is offered for what changed, and only the done ids are returned', ...);
it('the counts cannot be read: says so and opens nothing', ...);
// timeline.page.spec.ts, album.page.spec.ts
it('Tags is in More for whoever may upload, not for a viewer; after Save the selection is cleared', ...);
it('what failed stays selected', ...);
```

- [ ] **Step 2: Run** the web specs. Expected: the new ones FAIL.
- [ ] **Step 3: Implement.** `counts` and `list` are read before the dialog opens, as Add to album does. The pages pass the returned ids to `unselect`.
- [ ] **Step 4: Run** the web specs and `pnpm i18n:check`. Expected: PASS.
- [ ] **Step 5: Look** at the dialog and the More menu at 1440 and 375, light and dark, compact and large: no tags, 30 tags, a 100-character one, the field with suggestions, everything touched. Fix what is wrong.
- [ ] **Step 6: Commit** `feat(web): tags on many photos at once`.

---

### Task 9: End to end, and the documents

**Files:**
- Create: `apps/web-e2e/tests/photo-tags.spec.ts`
- Modify: `docs/architecture/{backend,authentication,frontend}.md`, `docs/design/README.md`, `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`

- [ ] **Step 1: Write the scenarios** (each in `chromium-en` and `chromium-ru`, tags unique per project and run, as `documents.spec.ts` makes them):

```ts
test('describes and tags a photo, presses the tag and goes back', ...); // tag 'a, b & c+ <run>'; reload keeps the filter; Back returns to the photo
test('tags a selection, filters by it, takes the tag off, Undo', ...);
test('renames a tag that is on a photo and on a document', ...); // both show the new name, one row on /tags
test('a viewer reads the description and tags and cannot change them', ...);
test('a tag of a private photo shows to nobody else', ...); // the filter's section, /tags, the suggestions
```

- [ ] **Step 2: Run** `pnpm e2e`. Expected: PASS, all files.
- [ ] **Step 3: Update the documents** as the spec's "Documents to update in the same change" lists. In the roadmap A11g goes into the table and before A11e in A11, settled, with what is deferred: descriptions and keywords inside files, a second upload from Lightroom, the mode for going through photos, tags as a filter in albums and the trash. The agreed rule for words in files goes to the Lightroom item under A15.
- [ ] **Step 4: Run** `pnpm lint && pnpm typecheck && pnpm build && pnpm test`. Expected: PASS. `git status` shows no stale generated file after `pnpm openapi && pnpm api-client:build && pnpm db:types`.
- [ ] **Step 5: Commit** `test(web): photo tags end to end` and `docs: photo descriptions and tags (A11g)`.
