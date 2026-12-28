# Photo Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A field on the photos page finds photos and videos by descriptions, tags, people and album titles.

**Architecture:** `q` is one more parameter of the filter the four timeline requests share. The server first turns each word into the people, tags and albums it means, then one subquery collects, for every asset, which words it has. On the web `q` is one more part of `TimelineFilter`, so the address, stores and viewer carry it; it is not a condition of the filter panel.

**Tech Stack:** NestJS, Kysely, PostgreSQL 18; Angular 22 signals, NgRx SignalStore, Material, Transloco; Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-28-photo-search-design.md`

## Global Constraints

- Every word must be found, each of them anywhere: description, tag, confirmed person, album. At most 100 characters and 8 words; words under 2 characters are left out, and little words when there are others.
- Texts (descriptions, tags, albums): by word forms and by the beginning. People: `name`, `surname`, `first_name`, `middle_name`, `birth_surname` as written, a whole name before a beginning; never `note` or contacts.
- Only `visibleAssets` are found; only `visibleAlbums` count. Documents' own search does not change.
- Bad `q` (over 100 characters after trimming, NUL, given twice, `q[…]`): `400 INVALID_REQUEST { field: "q" }`. No word in it: limits nothing.
- With 50,000 items each of the four requests answers within 300 ms.
- Additive to `/api/v1`; after the change `pnpm openapi && pnpm api-client:build`, after the migration `pnpm db:types`; generated files are committed.
- Tokens only; both size modes and themes; en and ru; no `::ng-deep`, `!important`, `.mat-mdc-*`. A feature's `ui` imports neither `web-core`, `data-access` nor the API client.
- Every task ends with `pnpm lint && pnpm typecheck` clean before its commit. Do not run lint and web tests at once. Commits end with the attribution lines of the session.

Paths: `api/` is `apps/api/src/modules/`, `gallery/` is `libs/web/features/gallery/src/`. API specs: `pnpm --filter @swarm-keeper/api test <name>`; web specs: `pnpm --filter @swarm-keeper/web test`.

**Measured on 50,000 visible photos, 78,000 named faces, 94,000 album entries:** one subquery with a mask of words takes 22–257 ms in the worst case (8 words, each on most photos); a condition per word took up to 480–840 ms. No GIN index is needed within the limit.

## Review Focus

1. Words pasted from a Mac, where `й` and `ё` may be two characters each: found as if typed. (Task 1)
2. A tile pressed less than 300 ms after the last letter: the photo opens and stays open; the late search must not navigate away from it. (Task 2)
3. A query with `{`, `}`, `{{x}}`, `<b>` or `'`: the "Nothing found" heading shows it as typed, and nothing breaks. (Task 2)
4. Delete, Escape and arrows pressed in the field: they edit the text and never trash, unselect or move photos. (Task 2)
5. A query of query syntax (`& | ! :* ( ) '`) or of signs PostgreSQL's parser does not take for a word (`½`): `200`, never `500`. (Task 1)

---

### Task 1: The search on the server

**Files:**
- Create: `apps/api/migrations/<stamp>_photo_search.ts` (`pnpm db:new photo_search`), `api/assets/{search-words,photo-search,visible-albums}.ts`
- Modify: `api/assets/{timeline-filter,timeline.service,timeline-covers.service,details.service,index}.ts`, `api/albums/{albums.service,shown.service,index}.ts`, `api/documents/text-search.ts`; regenerated `database/schema.ts`, `openapi.json`, API client
- Test: `api/assets/photo-search.spec.ts` (new); `searchWords` cases move from `api/documents/text-search.spec.ts` to `api/assets/search-words.spec.ts`

**Interfaces — Produces:**

```ts
// search-words.ts: moved unchanged from documents/text-search.ts, which imports it through assets/index.ts
export const MAX_WORDS = 8;
export function searchWords(q: string): string[];
// visible-albums.ts: visibleAlbums moved unchanged from albums.service.ts (assets may not import albums);
// albums/index.ts goes on exporting it
// photo-search.ts
export interface WordHits { word: string; people: string[]; tags: string[]; albums: string[] }
export interface PersonNames { id: string; name: string; surname: string | null; firstName: string | null; middleName: string | null; birthSurname: string | null }
export function peopleCalled(word: string, people: readonly PersonNames[]): string[];
export function searchPhotos(trx: Transaction<DB>, ctx: FamilyContext, words: readonly string[]): Promise<WordHits[]>;
export function hasAllWords(ctx: FamilyContext, hits: readonly WordHits[]): RawBuilder<boolean>;
// timeline-filter.ts
export interface TimelineFilter { /* as now */ search: readonly WordHits[] } // NO_FILTER.search = []
export type AskedFilter = Omit<TimelineFilter, 'search'> & { words: string[] };
export type FilterQuery = Partial<Record<Exclude<keyof TimelineFilter, 'search'> | 'q', unknown>>;
export function parseFilter(query: FilterQuery): AskedFilter;
export function resolveFilter(trx: Transaction<DB>, ctx: FamilyContext, asked: AskedFilter): Promise<TimelineFilter>;
```

`matchingAssets` keeps its signature, so a filter that was not resolved does not compile.

- [ ] **Step 1: The migration.** `up` creates the function and the column, `down` drops both; run `pnpm db:migrate && pnpm db:types`, then `db:migrate:down` and `db:migrate` again.

```sql
create function photo_words(text) returns tsvector language sql immutable parallel safe strict
return to_tsvector('russian'::regconfig, <n>) || to_tsvector('simple'::regconfig, <n>)
-- <n>: regexp_replace(translate(lower(normalize($1, NFC)), 'ё', 'е'), '[^[:alnum:]]+', ' ', 'g')
alter table asset add column search_words tsvector generated always as (photo_words(description)) stored
```

- [ ] **Step 2: Failing tests of names** in `photo-search.spec.ts`, `describe('peopleCalled')`, with people Виктор, Виктория, Иван, Пётр Иванов (`surname: 'Иванов'`), Анна-Мария and Валентина (`birthSurname: 'Ким'`):

```ts
expect(called('виктор')).toEqual(['Виктор']);
expect(called('вик')).toEqual(['Виктор', 'Виктория']);
expect(called('иван')).toEqual(['Иван']);
expect(called('иванов')).toEqual(['Пётр Иванов']);
expect(called('петр')).toEqual(['Пётр Иванов']);
expect(called('мария')).toEqual(['Анна-Мария']);
expect(called('ким')).toEqual(['Валентина']);
expect(called('оли')).toEqual([]);
```

- [ ] **Step 3: Failing tests of the routes** in the same file, with `peopleKit` and faces inserted as `timeline.spec.ts` does in `with people`. `found(who, q)` returns the ids of `GET /timeline?q=`. One test for each line:
  - a word in a description, a tag, a person, an album; `бабушка дача` where the person is Бабушка and the album is «Дача»; the same two words when only one of them holds gives nothing; a video by tag and by album
  - `дачи`, `ДАЧУ`, `дач` find «Дача»; `photo` finds "photos"; `велос` finds «велосипед»; `елка` finds «Ёлка» and `ёлка` finds «елка»; `1985` finds `12.03.1985`
  - `на даче` finds «Дача» without «на»; `на` alone finds a description with «на»; `я дача` finds «Дача»
  - text and query in NFD (`'Ёлка й'.normalize('NFD')`) are found by the NFC query and the other way round
  - somebody else's private album with my family photo in it: nothing for me, the photo for its author; the same with `hidden_with_member_at` set; somebody else's private photo with a matching description; another family with the same words
  - a person only suggested for a face (`suggested_id`), and one named on a photo now a document: nothing
  - `q` with each of `owner=me`, `visibility=private`, `uploadedAfter`, `kind=photo`, `favorite=true`, `person`, `tag`: the intersection
  - for one `q`: the sums of `/timeline/summary` equal the count of `/timeline` paged by `limit=1`; `/timeline/covers` names only found ids; `/assets/:id/neighbors` steps over a photo that does not match
  - after `PATCH` of an album's title, a tag's name, a person's name: found by the new word, not by the old
  - `400 { code: 'INVALID_REQUEST', params: { field: 'q' } }` for 101 characters, `%00`, `q=a&q=b`, `q[]=a`, `q[x]=a`; 100 characters with spaces around them are `200`
  - `''`, `'  '`, `'!?'`, `'д'` answer as without `q`; `"& | ! :* ( ) ' \\"`, `½½`, `'a:*'` and 12 words are `200`
- [ ] **Step 4:** `pnpm --filter @swarm-keeper/api test photo-search`. Expected: FAIL, the module is missing.
- [ ] **Step 5: Implement.**
  - `parseFilter` checks `q` (reuse the `[`-guard of `parseMany`), then `words = [...new Set(searchWords(q.normalize('NFC')))]`.
  - `searchPhotos`: drop words with `numnode(to_tsquery('russian', word)) = 0` unless none is left; read the family's people once and use `peopleCalled` (names split like queries, same folding); read tags and `visibleAlbums` whose `photo_words(name)` / `photo_words(title)` match. A word's query everywhere is `to_tsquery('russian', word) || to_tsquery('simple', word || ':*')`. When there are words, `set_config('jit', 'off', true)`, as in covers.
  - `hasAllWords`, the measured form; `n` is the word's index, ids of several words are merged into one mask, and a source without ids is left out:

```sql
asset.id in (
  select asset_id from (
    select id as asset_id, (case when search_words @@ <q0> then 1 else 0 end | …) as mask
      from asset where family_id = <f> and (search_words @@ <q0> or …)
    union all select face.asset_id, h.mask from face
      join unnest(<ids>::uuid[], <masks>::int[]) as h(id, mask) on h.id = face.person_id
      where face.family_id = <f> and face.state = 'named'
    union all … asset_tag on tag_id … union all … album_asset on album_id
  ) hit group by asset_id having bit_or(mask) = <2^words - 1>)
```

  - The three services call `resolveFilter` inside `familyDb.run`. `ApiTimelineFilter` documents `q` (`type: string`, `maxLength: 100`).
- [ ] **Step 6:** `pnpm --filter @swarm-keeper/api test`. Expected: PASS, the documents' search specs unchanged but for the move.
- [ ] **Step 7:** `pnpm openapi && pnpm api-client:build`, lint, typecheck; commit `feat(api): search photos by descriptions, tags, people and albums`.

### Task 2: The field on the photos page

**Files:**
- Create: `gallery/ui/photo-search.{ts,html,scss}`
- Modify: `gallery/data-access/timeline-filter.ts`, `gallery/feature/{photos-filter,photos-heading}.ts`, `gallery/feature/{timeline,overview}.page.{ts,html}`, `gallery/ui/{nothing-matches,index}.ts`, `apps/web/src/i18n/gallery/{en,ru}.json`
- Test: `timeline-filter.spec.ts`, `timeline.store.spec.ts`, `overview.store.spec.ts`, `timeline.page.spec.ts`, `overview.page.spec.ts`; `gallery/ui/photo-search.spec.ts`, `gallery/feature/photos-filter.spec.ts` (new)

**Interfaces — Consumes:** `q` of the four requests. **Produces:**

```ts
// timeline-filter.ts
export interface TimelineFilter { /* as now */ q: string }        // '' : no search
export type ConditionKey = Exclude<keyof TimelineFilter, 'q'>;    // what activeConditions, chips and panel use
export const MAX_SEARCH = 100;
export function narrows(filter: TimelineFilter): boolean;         // any condition, or a search
export interface FilterQuery { /* as now */ q?: string }
// photos-filter.ts, class PhotosFilter
readonly text: Signal<string>;   // what is in the field, ahead of the address by up to SEARCH_MS = 300
type(text: string): void;        // asks SEARCH_MS after the last call
searchNow(): void;               // Enter
clearSearch(): void;             // at once; the filter stays
clear(): void;                   // the conditions; the search stays
clearAll(): void;
// photo-search.ts, <sk-photo-search>
text = input.required<string>(); typed = output<string>(); entered = output<void>(); cleared = output<void>(); focus(): void;
// photos-heading.ts
focusSearch(): void;
// nothing-matches.ts
q = input(''); filtered = input(false);
```

- [ ] **Step 1: Failing tests.**
  - `timeline-filter.spec.ts`: `?q=%20дача%20` parses to `'дача'`; a NUL is taken out, 101 characters are cut to 100; `filterParams` gives `q: null` for `''`; `filterQuery` has no `q` key for `''`; `sameFilter` tells by `q`; `activeConditions` never lists it; `narrows` is true for `q` alone.
  - `photos-filter.spec.ts` (fake timers): three calls of `type` within 300 ms navigate once, with `replaceUrl`, `at: null` and the last text; a trailing space asks nothing; the address answering an earlier text does not overwrite what is being typed; `clear()` keeps `q`, `clearSearch()` keeps the conditions and cancels a waiting search, `clearAll()` drops both; a condition changed while a search waits keeps both; **a navigation of anybody else while a search waits cancels it, and `text()` is the address's again**; destroyed, it navigates no more.
  - `photo-search.spec.ts`: the cross is there only with text, clears and keeps the focus; Escape with text emits `cleared` and does not reach `document`, without text it does; Enter emits `entered`; Delete and arrows reach no page action (in `timeline.page.spec.ts`, with one photo selected); `maxlength` is 100; the phone button has `aria-expanded`, opens the row and focuses the field in the same task (iOS shows the keyboard only then: `detectChanges()` before `focus()`), and with text in the field does not close it.
  - Stores: `q` goes with the counts, months, covers; two searches answered in reverse order show the later one; what is shown stays until the new counts come; the selection goes.
  - Pages: the field is on all three levels whenever the filter button is, for a viewer role too; not on an empty archive; it is the same element, still focused, after results change, also to nothing and back; `q` that finds nothing shows `Nothing found for “<b>{{x}} {a} 'б”` as typed and not the empty-archive page, on Years too, without going to `/`; the button there says "Clear search", or "Clear search and filter" with a condition on, clears what it says and focuses the field.
- [ ] **Step 2:** run them. Expected: FAIL.
- [ ] **Step 3: Implement.** The look is the Documents search field (`mat-form-field`, `subscriptSizing="dynamic"`, `svgIcon="search"`), as tall as the filter button's row. `conditions().length > 0` in both pages becomes `narrows(…)`. Order in the heading: title, field, filter, tile size, levels; at `max-width: 37.5em` the magnifier button takes the field's place and the field gets a row of its own. Hooks: `photo-search`, `photo-search-clear`, `photo-search-open`. Texts:

| key `gallery.search.*` | en | ru |
| --- | --- | --- |
| `label` | Search photos | Поиск по фото |
| `hint` | Description, tag, person, album | Описание, тег, человек, альбом |
| `clear` | Clear search | Очистить поиск |
| `none.title` | Nothing found for “{q}” | По запросу «{q}» ничего не найдено |
| `none.clear` | Clear search | Сбросить поиск |
| `none.clearAll` | Clear search and filter | Сбросить поиск и фильтр |

- [ ] **Step 4:** web tests. Expected: PASS. Lint, typecheck; commit `feat(web): a search field on the photos page`.

### Task 3: What changes under a search

**Files:**
- Create: `gallery/data-access/word-changes.ts`
- Modify: `gallery/data-access/{timeline.store,viewer.store,index}.ts`, `gallery/feature/add-to-album.ts`
- Test: `timeline.store.spec.ts`, `viewer.store.spec.ts`, `add-to-album.spec.ts`

**Interfaces — Produces:**

```ts
/** A description was saved, or photos joined an album: a search may find others now. */
@Injectable({ providedIn: 'root' })
export class WordChanges { listen(listener: () => void): void; tell(): void } // as FaceChanges
```

- [ ] **Step 1: Failing tests.** With `q` in the query: a change told by `TagEdits`, `FaceChanges` or `WordChanges` reads the timeline again (counts and shown months), a photo that no longer fits leaves together with its place in the selection, and one that does stays loaded meanwhile; the viewer keeps the shown photo and reads its neighbours again. Without `q` a `WordChanges` asks for nothing, and tags and faces behave as before. `describe` tells after the server took it, not on failure; `AddToAlbum` tells when anything was added, also when a later part failed, and not when cancelled. Closing the viewer on a photo that left the search ends at its month, or stays where the page was when that month is gone, and asks no more than once.
- [ ] **Step 2:** run them. Expected: FAIL.
- [ ] **Step 3: Implement**: `void load()` in the timeline store, `void refreshNeighbors()` in the viewer store. The web never works out by itself whether a photo fits a search.
- [ ] **Step 4:** web tests. Expected: PASS. Lint, typecheck; commit `feat(web): a search follows changed descriptions, tags, names and albums`.

### Task 4: End to end, speed, looks, documents

**Files:**
- Create: `apps/web-e2e/tests/photo-search.spec.ts`
- Modify: `docs/architecture/{backend,frontend,i18n}.md`, `docs/design/README.md`, `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`, the spec's status

- [ ] **Step 1: The scenario**, en and ru, on `openLongTimeline` with words unique to the run: a person named on two photos (rows inserted with `sql`), one of the two in an album. Type both words: one tile, `q` in the address. Clear one word: two tiles. Open the first, go on with the arrow to the second, close: the field and both tiles are there. Reload: the same. Go to Years: one card. Type a word nobody wrote: the heading names it; its button brings the archive back. At 375 px: the magnifier, the row, the cross.
- [ ] **Step 2:** `pnpm e2e photo-search`, then the whole `pnpm e2e`. Expected: PASS.
- [ ] **Step 3: Speed.** On the e2e database with `pnpm db:demo --count 50000`, faces on most photos and an album with most of them, time each of the four routes over HTTP, five times: no `q`; one word on most photos; a word found nowhere; 8 words on most photos. Expected: every median under 300 ms, and without `q` as on `main`. If not, add the GIN index on `search_words` first and measure again.
- [ ] **Step 4: Looks**, by CLAUDE.md's UI verification: 1440 and 375, light and dark, compact and large, ru and en: empty, filled, 100 characters, nothing found, with chips, while selecting, on all three levels, and scrolled down when the search is typed. Fix and shoot again until clean.
- [ ] **Step 5: Documents**, as the spec lists them. Besides: `frontend.md` loses the `/search` row and the `search` feature in its two diagrams; the roadmap's A11e gets design, plan, settled and deferred (suggestions, why a photo was found, typos, dates in words, places); `docs/design/README.md` gets Search · Поиск and loses "the search bar" from "not yet described".
- [ ] **Step 6:** `pnpm lint && pnpm typecheck && pnpm build`, then `pnpm test`. Expected: clean. Commit `test(web): photo search end to end` and `docs: photo search (A11e)`.
