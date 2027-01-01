# Albums for Friends by a Link (A16) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A friend without an account opens a link, sees one album on a page of its own and downloads its originals; the family sees the mark, and whoever may open the album can replace or close the link.

**Architecture:** A new API module `links` holds the link, one rule of what friends see (`guestAssets`), separate anonymous routes under `/links/:secret`, and one shared ZIP per album made by the worker. The family is found by an RLS policy that shows a link only to who knows its exact secret; everything after that runs in `FamilyDb.run`. On the web a new lazy feature `shared-album` sits outside the signed-in shell; the gallery gets the dialog and the mark.

**Tech Stack:** NestJS, Kysely, PostgreSQL 18 (RLS), pg-boss, yazl, Angular 22 (signals, NgRx SignalStore), Vitest, Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2027-01-01-album-links-design.md`

## Global Constraints

- Branch `feat/album-links`. English in code, comments, docs and commits. Conventional Commits with the session's attribution lines.
- One link per album, no expiry date. The secret: `randomBytes(24).toString('base64url')`, 32 characters. It never goes into a log, an audit event or an error.
- Guest routes are the only new ones with `@AllowAnonymous()`. They never read the session, and never use `visibleAssets` or the author's `userId`: after the lookup they run as `SYSTEM_ACTOR`, and what is shown comes from `guestAssets` alone.
- An unknown, malformed, closed or replaced secret and an item friends do not see are all `404 { code: 'NOT_FOUND', params: {} }`.
- Guest answers never hold: the family's name, people's names, owner or uploader, visibility, tags, description, place, faces, file name, `sortAt`, or how many items are left out.
- JSON answers to guests: `Cache-Control: no-store`. Every guest answer, redirects too: `Referrer-Policy: no-referrer`. Presigned URLs keep today's lives: 1 h, video 6 h.
- The ZIP: the files shown (`asset.blob_id`), at most `EXPORT_MAX_ITEMS` (5000) and `EXPORT_MAX_BYTES` (50 GiB), kept `EXPORT_KEEP_DAYS` (7).
- API changes are additive. After a route or schema change: `pnpm openapi && pnpm api-client:build`, both files committed. After a migration: `pnpm db:types`, `schema.ts` committed.
- Web: no literal text in templates, en and ru keys together, tokens only, standalone + OnPush + signals, features never import each other.
- API tests need `pnpm infra:up`. One file: `pnpm --filter @swarm-keeper/api exec vitest run <path>`. Web: `pnpm --filter @swarm-keeper/web test`. Never run the API's tests beside the worker's.

## Review Focus

1. **A damaged link** (cut short, a full stop or `?fbclid=…` added by a chat): the "not available" page or the album, never a 500 or the sign-in page (Tasks 3, 8).
2. **The link is closed, or a photo hidden, while a friend has the page open**: the next photos, the viewer and the download say so; nothing spins for ever (Tasks 8, 9, 10).
3. **Somebody signed in opens the link**, the album's author or a member of another family: the same guest page with the same photos, no private ones more (Tasks 3, 8).
4. **Items without a preview, a size or a date, and videos still processing or failed**: a tile, a viewer that says what is wrong, and a working download (Tasks 3, 9).
5. **Two admins press Open at once, or Replace after somebody closed it**: one link for both; a message, not a new link by surprise (Tasks 2, 7).

---

### Task 1: The link, its lookup, and what friends see

**Files:**
- Create: migration via `pnpm db:new album_links`; `apps/api/src/modules/links/{find-link.ts,guest-assets.ts,secret.ts,testing.ts}`
- Modify: `apps/api/src/database/schema.ts` (generated)
- Test: `apps/api/src/modules/links/link-tables.spec.ts`, `guest-assets.spec.ts`; the migration in `database/migrations.spec.ts` as the others

**Interfaces — produces:**
```ts
// secret.ts
export const newSecret: () => string;
export const isSecret: (value: unknown) => value is string;   // /^[A-Za-z0-9_-]{32}$/
// find-link.ts
export interface OpenLink { id: string; familyId: string; albumId: string }
/** Null for an unknown or malformed secret. A transaction of its own that sets only app.link_secret. */
export function findLink(db: Database, secret: string): Promise<OpenLink | null>;
export const guestContext = (link: OpenLink): FamilyContext => ({ familyId: link.familyId, userId: SYSTEM_ACTOR });
// guest-assets.ts
/** The assets friends see in this album: the same query type as `visibleWithPages`. Inside FamilyDb.run. */
export function guestAssets(trx: Transaction<DB>, albumId: string): ReturnType<typeof visibleWithPages>;
// testing.ts
export function startLinksApp(): …;                       // as startExportsApp, with LinksModule once Task 2 has it
export function linkKit(env): albumKit's & { openLink(who: Person, albumId: string): Promise<string> };  // inserts a row, returns the secret
```

**The migration:**
- `album_link`: `id` uuidv7, `family_id`, `album_id` (unique, FK `on delete cascade`), `secret` text unique, `opened_by` (FK user, `on delete set null`), `opened_at`, `updated_at`; `enable_family_rls`.
- `album_link_zip`: `id` uuidv7, `family_id`, `link_id` (FK `on delete cascade`), `name`, `files` text[] (each `<assetId>:<blobId>`, in the album's order), `status` check in (`queued`, `building`, `ready`, `failed`, `outdated`), `done` and `skipped` default 0, `total`, `bytes` bigint, `size` bigint null, `storage_key` null, `created_at`, `updated_at`, `ready_at`, `expires_at` null; `enable_family_rls`; a unique index on `(link_id) where status in ('queued', 'building')`.
- The lookup policy, which adds to `family_isolation` and only for reading:
```sql
create policy album_link_by_secret on album_link for select
  using (secret = nullif(current_setting('app.link_secret', true), ''))
```

`guestAssets` selects from `asset` alone with `exists` over `album_asset ⋈ album`, so the type stays that of `visibleWithPages`: `deleted_at` null, `page_of` null, kind `photo` or `video`, the album not hidden, and (album `family` and asset `family`) or (album `private` and `asset.owner_id = album.author_id`).

- [ ] **Step 1: Write the failing tests**
```ts
// link-tables.spec.ts
it('finds a link by its secret without a family', …)        // findLink → { id, familyId, albumId }
it('shows no links without the exact secret', …)            // app.link_secret unset, '' or another: select from album_link → []
it('gives the lookup nothing to change', …)                 // with only app.link_secret set, update and delete touch 0 rows
it('takes no malformed secret to the database', …)          // '', 31 and 33 characters, 'a.'…: null
it('allows one ZIP being made per link', …)                 // second 'queued' insert rejects; fine after the first is 'ready'
// guest-assets.spec.ts: one album of each kind holding own family, own private, a relative's family,
// a relative's private, a trashed one, a document, a page; and a photo outside the album
it('shows of a family album what the whole family sees', …) // [own family, relative's family]
it('shows of a private album only what is the author\'s', …)// [own family, own private]
it('follows a change at once', …)                           // hidden, trashed, taken out → gone; album made family → the list changes
it('shows nothing of a hidden album', …)
```
- [ ] **Step 2: Run** both files. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement**; `pnpm db:migrate && pnpm db:types`; check `pnpm db:migrate:down` and up again.
- [ ] **Step 4: Run** both and `migrations.spec.ts`. Expected: PASS. **Commit** `feat(api): links to albums and what friends see of them`

### Task 2: Opening, replacing and closing

**Files:**
- Create: `links/{links.module.ts,links.service.ts,links.controller.ts,openapi.ts,index.ts}`
- Modify: `albums/{album-rights.ts,albums.service.ts,openapi.ts,index.ts,testing.ts}`, `identity/{member-files.ts,index.ts}`, `app.module.ts`, `src/index.ts`, `openapi/openapi.ts`, `apps/api/openapi.json`, `libs/web/api-client/src/schema.ts`
- Test: `links/links.spec.ts`, `albums/albums.spec.ts`, `identity/member-files.spec.ts`

**Interfaces:**
```ts
// album-rights.ts; exported from albums/index.ts with albumRights, findVisible, albumNotFound
export const mayOpenLink = mayEdit;
export function mayCloseLink(r: AlbumRights, ctx: FamilyContext, album: AlbumOwnership): boolean;  // mayOpenLink, or the author
// Album (API) gets: linkOpen, canOpenLink, canCloseLink: boolean
// identity/member-files.ts, exported from identity/index.ts
/** Deletes the links of these albums; the ZIPs' keys go to orphan_object. Returns the albums that had one. */
export function dropAlbumLinks(trx: Transaction<DB>, familyId: string, albumIds: readonly string[]): Promise<string[]>;
// links.service.ts
export interface AlbumLink {
  url: string | null;          // `${publicUrl()}/s/${secret}`; null for an author who may only close it
  openedAt: string; openedBy: string | null;   // the person's account name
  hidden: number;              // see below
}
```

| Route (all `@RequirePermission('album', 'read')`, the service decides) | Who | Answer |
| --- | --- | --- |
| `GET /albums/:id/link` `getAlbumLink` | `mayCloseLink` | `AlbumLink`; not open `404 LINK_NOT_FOUND` |
| `POST /albums/:id/link` `openAlbumLink` | `mayOpenLink` | 201 `AlbumLink`; already open: the same link, no second audit event |
| `POST /albums/:id/link/replace` `replaceAlbumLink` | `mayOpenLink` | 200 `AlbumLink` with a new secret, `opened_by` and `opened_at` anew; not open `404 LINK_NOT_FOUND` |
| `DELETE /albums/:id/link` `closeAlbumLink` | `mayCloseLink` | 204, also when not open |

An album the caller does not see is `404 ALBUM_NOT_FOUND`, one without the right `403 FORBIDDEN`. Each change locks the album (`findVisible` with `forUpdate`), bumps `album.updated_at` (`linkOpen` travels in its record) and audits `album.link-open`, `album.link-replace` or `album.link-close` with no params.

`hidden` counts live photos and videos of the album that the caller sees and friends do not. In a family album that is only the caller's own private ones, so an admin never learns of others'; in a private one, relatives' family ones.

`hidePrivateAlbums` calls `dropAlbumLinks` for what it hides and audits `album.link-close` for each; `AlbumsService.remove` calls it before deleting. Replacing drops the link's ZIPs as well: delete and insert.

- [ ] **Step 1: Write the failing tests**
```ts
it('author, admin and owner open a family album; a member and a viewer do not', …)   // 201 ×3, 403 ×2
it('only the author opens a private album', …)               // admin: 404 ALBUM_NOT_FOUND
it('gives both who open at once one link', …)                // Promise.all of two POSTs: equal urls, one audit event
it('replacing makes the old secret unknown', …)              // findLink(old) null, findLink(new) found
it('does not open what was closed meanwhile', …)             // replace after delete: 404 LINK_NOT_FOUND, still closed
it('an author who became a viewer closes the link, and cannot read, open or replace it', …)  // url null; 403; 204
it('says to everyone who sees the album that it is open', …) // linkOpen true for a viewer, canOpenLink false; no secret in the list
it('tells an admin nothing of others\' private photos', …)   // hidden 0 for the admin, 2 for who owns them
it('counts relatives\' photos in a private album', …)
it('audits without the secret', …)                           // three actions; JSON.stringify(rows) has no secret
it('is closed with its album', …)                            // DELETE /albums/:id → findLink null, ZIP keys in orphan_object
it('another family\'s album is not found', …)
it('stays open when the album changes between private and family', …)   // the same secret; `hidden` follows
// member-files.spec.ts
it('a leaving author closes the links of private albums, not of family ones', …)     // and coming back opens nothing
```
- [ ] **Step 2: Run; expect FAIL. Implement.** Register `LinksModule` in `AppModule`, export it from `src/index.ts`, and put `LINKS_SCHEMAS` beside `ALBUMS_SCHEMAS`.
- [ ] **Step 3: Run** the three files, then `pnpm openapi && pnpm api-client:build && pnpm typecheck`. Expected: PASS; fix the web's test albums that lack the new fields. **Commit** `feat(api): open, replace and close the link of an album`

### Task 3: What a guest reads

**Files:**
- Create: `links/{guest.controller.ts,guest.service.ts,guest-headers.ts}`
- Modify: `assets/previews.service.ts`, `assets/index.ts`, `links/{links.module.ts,openapi.ts}`, the generated API files
- Test: `links/guest.spec.ts`; `assets/previews.spec.ts` stays green

**Interfaces:**
```ts
// previews.service.ts: what follows the check of who may see, as functions over an already narrowed query
export type AssetQuery = ReturnType<typeof visibleWithPages>;
export function derivativeUrl(storage: BlobStorage, q: AssetQuery, kind: DerivativeKind): Promise<string>;
export function shownFileUrl(storage: BlobStorage, q: AssetQuery): Promise<string>;
export function videoUrl(storage: BlobStorage, q: AssetQuery): Promise<string>;
// They throw the same 404 codes as today; PreviewsService uses them too.

export interface GuestAlbum {
  title: string; count: number;
  firstDay: string | null; lastDay: string | null;          // YYYY-MM-DD of taken_at_local; items without one left out
  cover: { id: string; pictureVersion: number } | null;     // the chosen one if in guestAssets, else the first added
  tooLarge: boolean;                                        // over 5000 items or 50 GiB of the files shown
}
export interface GuestItem {
  id: string; kind: 'photo' | 'video'; status: 'processing' | 'ready' | 'failed';
  width: number | null; height: number | null; durationMs: number | null;
  takenAt: { local: string; offset: number | null } | null;
  pictureVersion: number;
  video: { status: 'processing' | 'ready' | 'failed' } | null;   // as the asset details work it out
}
export interface GuestPage { items: GuestItem[]; nextCursor: string | null }
export interface GuestView { item: GuestItem; previous: string | null; next: string | null }
```

Controller `@Controller('links/:secret')`, every route `@AllowAnonymous()` with `security: []` in OpenAPI:

| Route | Answer |
| --- | --- |
| `GET /` `getSharedAlbum` | `GuestAlbum` |
| `GET /items?cursor&limit` `listSharedItems` | `GuestPage`, `(sort_at, id)` ascending, `parseLimit` and `parseCursor` as the album's |
| `GET /items/:id` `getSharedItem` | `GuestView` |
| `GET /items/:id/thumb?size=256\|512`, `/preview`, `/video`, `/file` | 302 through `redirect(…)`; cache as `PreviewsController` has |

- [ ] **Step 1: Write the failing tests**
```ts
it('shows an album to somebody without a session', …)        // title, count, days, cover
it('tells nothing but what is listed', …)                    // Object.keys of all three answers equal the interfaces'; the JSON has no owner id, file name or family name
it('shows the same to the author, signed in, and to another family', …)   // identical bodies, no private photo more
it('pages oldest first and knows the neighbours', …)         // limit=2 over 5; previous and next skip what is hidden
it('takes the first photo added when the cover is hidden', …)
it.each(['x', 'a'.repeat(31), `${secret}.`, '%00'])('a damaged link %s is not found', …)   // 404 NOT_FOUND on every route
it('finds nothing else with a good secret', …)               // another album's item, another family's, a document, a page, a hidden one: 404 on item, thumb, preview, video, file
it('is over at once when closed, replaced or deleted', …)    // every route 404
it('gives the picture as it is shown, under its own name', …)// a turned HEIC: the .jpg copy; else the uploaded bytes; attachment
it('copes with items that lack things', …)                   // no size, no date, failed, video processing: 200 with nulls; thumb 404 PREVIEW_UNAVAILABLE; /file still 302
it('lets nobody keep the answers or learn the link', …)      // no-store on JSON, no-store on /file, Referrer-Policy everywhere, 404s too
it('says when an album is too large', …)                     // blob sizes seeded over 50 GiB
```
- [ ] **Step 2: Run; expect FAIL. Implement.** `guest-headers.ts` is an interceptor or middleware of this controller that sets both headers before the handler, so that errors carry them; `redirect` overrides the cache.
- [ ] **Step 3: Run** `guest.spec.ts`, `previews.spec.ts`; regenerate the API files. Expected: PASS. **Commit** `feat(api): an album for guests`

### Task 4: Asking for the album's ZIP

**Files:**
- Create: `links/link-zip.service.ts`, `links/zip-files.ts`
- Modify: `exports/{index.ts,export-limits.ts}`, `links/{guest.controller.ts,links.module.ts,openapi.ts}`, the generated API files
- Test: `links/link-zip.spec.ts`

**Interfaces:**
```ts
// export-limits.ts: laneFor uses it too
export function isLarge(items: number, bytes: number): boolean;
// zip-files.ts
/** `<assetId>:<blobId>` of all friends see, in the album's order, and the bytes of the files shown. */
export function zipFiles(trx: Transaction<DB>, albumId: string): Promise<{ files: string[]; bytes: number }>;
export const same: (a: readonly string[], b: readonly string[]) => boolean;    // as sets
export const within: (a: readonly string[], b: readonly string[]) => boolean;  // every one of a is in b
// link-zip.service.ts
export const LINK_ZIP = 'link.zip'; export const LINK_ZIP_LARGE = 'link.zip-large';
export interface LinkZipJob { familyId: string; zipId: string }
export interface GuestZip { id: string | null; status: 'waiting' | 'queued' | 'building' | 'ready' | 'failed' | 'outdated'; done: number; total: number; size: number | null }
```

`POST /links/:secret/zip` `prepareSharedZip` (200) locks the link's row, reads `zipFiles`, and then:

| There is | It does |
| --- | --- |
| nothing friends see · more than the limits | `422 EXPORT_EMPTY` · `422 EXPORT_TOO_LARGE { maxItems, maxBytes }` |
| a `ready` one, not expired, `same` files | answers it |
| one being made, `same` files | answers it |
| one being made, its files `within` the album's (only additions) | `{ id: null, status: 'waiting', … }` with its progress; the client asks again |
| one being made, not `within` | marks it `outdated`, then as below |
| none of these | inserts a `queued` row and sends the job, with `EXPORT_RETRY`, in the same transaction |

`GET /links/:secret/zip/:zipId` `getSharedZip` answers the row of this link; one whose files are no longer `within` the album's is `outdated`, whatever its state. `GET …/:zipId/file` `getSharedZipFile`: 302 to a presigned attachment (`no-store`, 1 h); `outdated` or not ready `409 EXPORT_NOT_READY`. An expired one, or another link's, is `404 NOT_FOUND`.

- [ ] **Step 1: Write the failing tests**
```ts
it('makes one ZIP for two who ask at once', …)               // Promise.all: the same id, one row, one job
it('gives a ready one to the next friend', …)                // the same id, no new job
it('makes a new one after any change', …)                    // added, removed, hidden, turned (another blob_id): another id
it('lets who waited have it without what was added', …)      // row building, photo added: GET building → ready → /file 302; POST meanwhile: waiting, id null
it('takes back one with a photo that was hidden since', …)   // GET outdated, /file 409; POST: a new one, the old row outdated
it('is out of reach with another or a closed link', …)       // 404 on both GETs
it('refuses an empty and a too large album', …)
it('can be asked for again after it failed', …)
it('is in nobody\'s downloads', …)                           // GET /exports of the author: []; three own exports can still be asked for
```
- [ ] **Step 2: Run; expect FAIL. Implement.** The name comes from `exportFileName({ kind: 'album', title, … })`. Export from `exports/index.ts`: the limits, `isLarge`, `EXPORT_RETRY`, `exportFileName`, and for Task 5 `ZipUpload`, `openSource`, `Cancelled`, `Expired`, `StorageFailure`, `EntryNames`, `cleanName`, `entryTime`.
- [ ] **Step 3: Run**; regenerate the API files. Expected: PASS. **Commit** `feat(api): ask for the ZIP of a shared album`

### Task 5: Making the ZIP

**Files:**
- Create: `links/{build-link-zip.ts,link-zip-cleanup.ts,link-jobs.ts}`
- Modify: `links/links.module.ts`, `apps/worker/src/worker.module.ts`
- Test: `links/build-link-zip.spec.ts`, `links/link-zip-cleanup.spec.ts`

**Interfaces:** `BuildLinkZip.run(job: LinkZipJob, attempt: JobAttempt): Promise<void>`; `LinkZipCleanup.run(now?: Date): Promise<void>`; `LinkJobs` works both lanes with `concurrency: 1` and schedules `link.zip-cleanup` at `47 3 * * *`.

The builder follows `BuildExport`: an attempt's own key (`exports/<familyId>/link-<zipId>-<uuid>.zip`), the row's `storage_key` must still be that key for every write, nothing is compressed, progress every 10 files. It differs in three ways:
- It packs `guestAssets`' shown blobs, a corrected copy named with `copyName`, and only what is in the row's `files`.
- At every progress step and in the transaction that marks it `ready`, it reads `zipFiles` again. No row (the link was closed) or `outdated` stops it with `Cancelled`; files no longer `within` the album's mark the row `outdated` and stop it. Its object is deleted each time.
- A failure on the last attempt is `failed`; the error is only logged, by ZIP id.

"The work starts again" comes from the friend's page, which asks anew when told `outdated` (Task 10): with nobody waiting there is nothing to make.

- [ ] **Step 1: Write the failing tests**
```ts
it('packs what friends see, as it is shown', …)              // zipEntries: names, bytes, oldest first; a turned HEIC as .jpg; equal names get (2); no private or hidden file
it('goes on when photos are only added', …)                  // ready, without the new one
it('stops when a photo is hidden half way', …)               // 12 photos, storage stub hides one after the 5th: row outdated, no object left
it('does not hand out one that changed at the very end', …)  // hidden after the last file, before finish: outdated, no object
it('stops when the link is closed', …)                       // no row, no object, no error
it('skips a file whose bytes are gone', …)                   // skipped 1, ready
it('fails after the last attempt and not before', …)
// cleanup
it('deletes expired, failed and outdated ones, and all ready but the newest', …)   // keys in orphan_object, swept
it('gives up one untouched for two days', …)                 // EXPORT_STUCK_DAYS → failed
```
Failed and outdated rows go after a day; a ready one that is not the newest as well, so that nobody loses a file they just waited for.
- [ ] **Step 2: Run; expect FAIL. Implement.** The sweep of `orphan_object` is `PurgeService.sweep`, as in `ExportCleanup`.
- [ ] **Step 3: Run** both, then `pnpm --filter @swarm-keeper/worker test`. Expected: PASS. **Commit** `feat(worker): make the ZIP of a shared album`

### Task 6: The viewer's parts for both

**Files:**
- Move: `gallery/src/ui/{media-view.*,stage-gestures.ts,zoom-geometry.ts}` with their specs, and `Point`, `Size`, `Place`, `Fractions`, `fitPicture`, `placeOf` of `face-geometry.ts`, to `libs/web/ui/src/viewer/`; `formatTaken` and `formatOffset` of `viewer-format.ts` to `libs/web/ui/src/dates/taken.ts`; `OPEN_DOWNLOAD` of the downloads feature to `libs/web/core/src/open-download.ts`
- Modify: `libs/web/ui/src/{index.ts,tiles/picture-url.ts,tiles/photo-tile.ts}`, `gallery/src/ui/index.ts` and what imported them, `apps/web/src/i18n/{en,ru}.json`, `gallery/{en,ru}.json`
- Test: the moved specs; `photo-tile.spec.ts`, `media-view.spec.ts`

**Interfaces — produces:**
```ts
/** Where pictures come from; a page for guests provides its own. */
export interface PictureSource {
  picture(id: string, what: 'thumb' | 'preview' | 'file', version: number, size?: 256 | 512): string;
  video(id: string): string;
}
export const PICTURE_SOURCE: InjectionToken<PictureSource>;   // providedIn root: pictureUrl and /api/v1/assets/:id/video
// TileView: originalName and sortAt become optional. Without a name the label is "Photo" or "Video" and the date, if there is one.
```
`PhotoTile` and `MediaView` inject `PICTURE_SOURCE`. The two notes of `MediaView` move from `gallery.viewer.*` to the root keys `viewer.processing` and `viewer.failed`; new root keys `tiles.photo` (Photo / Фото) and `tiles.video` (Video / Видео).

- [ ] **Step 1: Write the failing tests**
```ts
it('takes its pictures from the source of the page', …)      // both components, a stub source
it('names a photo without a file name by its date', …)       // "Photo, July 4, 2026"; without a date "Photo"
```
- [ ] **Step 2: Run; expect FAIL. Implement** the move with no change of behaviour, then the token.
- [ ] **Step 3: Run** the web's tests, `pnpm lint`, `pnpm --filter @swarm-keeper/web build` (the initial bundle stays under its budget). Look at the viewer, a zoomed photo and a video in the archive at 1440 and 375 px: as before. **Commit** `refactor(web): share the viewer's parts`

### Task 7: The dialog and the mark

**Files:**
- Create: `gallery/src/ui/share-album.dialog.{ts,html,scss}`, `gallery/src/data-access/album-link-api.ts`, `gallery/src/feature/share-album.dialog.spec.ts`
- Modify: `gallery/src/feature/album.page.{ts,html,scss,spec.ts}`, `gallery/src/data-access/album.store.ts`, `gallery/src/ui/album-card.{ts,html,scss}`, `apps/web/src/i18n/gallery/{en,ru}.json`, `libs/web/ui/icons.json` (`link`; `pnpm icons:build`)

**Interfaces:**
```ts
class AlbumLinkApi { get(albumId): Promise<AlbumLink>; open(albumId): Promise<AlbumLink>; replace(albumId): Promise<AlbumLink>; close(albumId): Promise<void> }
/** The layer `ui` may not call the API or import its types: the page passes the actions, and the
 * dialog declares `SharedLink { url; openedAt; openedBy; hidden }`, which the API's AlbumLink fits. */
interface ShareAlbumData { visibility: 'private' | 'family'; personal: boolean; canOpen: boolean; link: SharedLink | null; actions: { open(): Promise<SharedLink>; replace(): Promise<SharedLink>; close(): Promise<void> } }
AlbumStore.reloadAlbum(): Promise<void>      // after the dialog closes
AlbumCardData gets linkOpen: boolean
```

The menu item `album-share` is there when `canOpenLink || (linkOpen && canCloseLink)`, and `hasMenu` counts it. Hooks: `share-open`, `share-url`, `share-copy`, `share-replace`, `share-close`, `share-hidden`, `album-link-open` (the mark on the page and on the card).

| Key `gallery.share.*` | en | ru |
| --- | --- | --- |
| `action` | Show to friends | Показать друзьям |
| `what` | Anyone with the link can view this album and download its originals without signing in, also what is added later. | Любой, у кого есть ссылка, сможет без входа смотреть этот альбом и скачивать оригиналы, включая добавленные позже. |
| `coordinates` | Originals keep the coordinates of where they were taken. | В оригиналах сохраняются координаты съёмки. |
| `family` | The family will see that the album is open by link. | Семья увидит, что альбом открыт по ссылке. |
| `open`, `cancel` | Open by link, Cancel | Открыть по ссылке, Отмена |
| `title` | The album is open by link | Альбом открыт по ссылке |
| `copy`, `copied` | Copy, Link copied | Копировать, Ссылка скопирована |
| `hiddenOwn` | Your private photos and videos friends do not see: {count} | Ваши личные фото и видео, которых друзья не видят: {count} |
| `hiddenRelatives` | Relatives' photos and videos friends do not see: {count}. To show them, make the album a family one. | Фото и видео родственников, которых друзья не видят: {count}. Чтобы показать их, сделайте альбом семейным. |
| `opened` | Opened {date}, {name} | Открыт {date}, {name} |
| `replace`, `close`, `done` | Replace link, Close access, Done | Заменить ссылку, Закрыть доступ, Готово |
| `replaceAsk` | The old link will stop working. Friends will need the new one. | Старая ссылка перестанет работать. Друзьям понадобится новая. |
| `mark` | Open by link | Открыт по ссылке |
| `gone` | The link was closed meanwhile. | Ссылку тем временем закрыли. |
| `failed` | Couldn't change the link. Try again | Не удалось изменить ссылку. Попробуйте ещё раз |

- [ ] **Step 1: Write the failing tests**
```ts
it('offers it to who may open the album', …)                 // canOpenLink; not for a plain member; for an author-viewer only while open
it('says what opening means, and only then opens', …)        // three sentences; `family` not for a private album nor in a personal archive; no POST before the button
it('shows, copies, replaces and closes the link', …)         // the clipboard gets the url; Replace asks first and shows the new one; Close → the dialog closes, the mark goes
it('says how many friends do not see', …)                    // hiddenOwn in a family album, hiddenRelatives in a private one, nothing at 0
it('copes with a link closed by somebody else', …)           // replace → 404 LINK_NOT_FOUND: `gone`, back to the first state
it('lets an author who is a viewer only close it', …)        // url null: no field, no Copy, no Replace
it('marks an open album on its page and card', …)            // role="img" with the name on the card; in a personal archive too
```
- [ ] **Step 2: Run; expect FAIL. Implement.** Where the clipboard is refused, the field's text is selected for copying by hand.
- [ ] **Step 3: Run; expect PASS.** Look at both states, the question before replacing, the mark and the card, 1440 and 375 px, en and ru, Compact and Large. **Commit** `feat(web): show an album to friends`

### Task 8: The friends' page

**Files:**
- Create: `libs/web/features/shared-album/{package.json,tsconfig.json,README.md}`, `src/index.ts` (exports `SHARED_ALBUM_ROUTES`), `src/data-access/{guest-api.ts,shared-album.store.ts,index.ts}`, `src/feature/{shared-album.routes.ts,shared-album.page.*,guest-pictures.ts,testing.ts,index.ts}`, `src/ui/{album-cover.*,not-available.*,index.ts}`, `apps/web/src/i18n/shared-album/{en,ru}.json`
- Modify: `tsconfig.base.json`, `apps/web/package.json` (then `pnpm install`), `apps/web/transloco.config.ts`, `apps/web/src/app/app.routes.ts` and its spec, `apps/web/src/index.html`
- Test: `shared-album.store.spec.ts`, `shared-album.page.spec.ts`, `app.routes.spec.ts`

**Interfaces:**
```ts
// app.routes.ts, before the shell, no guard, loaded lazily: { path: 's/:secret', … }; child 'photos/:id' comes in Task 9
class GuestApi { album(secret): Promise<GuestAlbum>; page(secret, cursor?): Promise<GuestPage>; item(secret, id): Promise<GuestView>; prepareZip(secret): Promise<GuestZip>; zip(secret, id): Promise<GuestZip>; zipUrl(secret, id): string }
/** In `feature/guest-pictures.ts` (data-access may not import web-ui); provided on the route: `/api/v1/links/<secret>/items/…`. */
class GuestPictures implements PictureSource { readonly secret: WritableSignal<string> }
SharedAlbumStore: { status: 'loading' | 'ready' | 'missing' | 'error'; album; items; nextCursor; open(secret): Promise<void>; loadMore(): Promise<void>; reload(): Promise<void> }
```

- The cover (`album-cover`): full width, `block-size: min(45dvh, 100vw)`, `object-fit: cover`, a scrim of `--scrim` under the text, which is `--on-viewer`. Without a picture, `--media-placeholder` with ink text. Title (h1, wraps anywhere), the count, the dates (`Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: 'UTC' }).formatRange`), and a slot for the button of Task 10.
- The grid: `justify`, `TileSizeService.rowHeight`, `TileKeys` and `loadNearEnd`, as `album.page.ts` does; tiles without rings, stars or locks. No size switch.
- While the page lives it sets the document's title to the album's and `<meta name="referrer" content="no-referrer">`, both before the first picture is asked for, and takes them back after. `index.html` gets `<meta name="robots" content="noindex, nofollow">`; nothing else there changes, so a chat's preview says only "Swarm Keeper".
- It never asks for `/me`, and nothing leads to signing in. A 404 at any time turns the page into `not-available`.

| Key `shared-album.*` | en | ru |
| --- | --- | --- |
| `count` | {count, plural, one {# photo or video} other {# photos and videos}} | {count} фото и видео |
| `empty` | There are no photos here yet | Здесь пока нет фото |
| `missing.title` | This album is not available | Альбом недоступен |
| `missing.text` | The link no longer works. Ask whoever sent it for a new one. | Ссылка больше не работает. Попросите новую у того, кто её прислал. |
| `error`, `retry`, `more` | Couldn't load the album, Try again, Show more | Не удалось загрузить альбом, Попробовать ещё раз, Показать ещё |

- [ ] **Step 1: Write the failing tests**
```ts
it('shows the cover, title, count and dates, then the photos', …)   // one day: a single date; no dates: none; no header or sign-in link
it('asks for pictures of the link only', …)                  // every src starts with /api/v1/links/<secret>/; no request to /me or /assets
it('opens without a session, and with one', …)               // app.routes: /s/abc matches outside the shell, no guard
it('says that the album is not available', …)                // 404 at first; 404 while loading more
it('offers to try again when the network fails', …)          // 'error', retry → ready; a failed next page keeps what is shown
it('says when there are no photos', …)
it('keeps the address to itself', …)                         // the meta tag is there before the first img, gone after leaving; the title comes back
it('speaks the browser\'s language', …)                      // ru: «48 фото и видео»
```
- [ ] **Step 2: Run; expect FAIL. Implement.**
- [ ] **Step 3: Run** the web's tests, `pnpm lint`, the build. Look at: a light and a dark cover, a portrait one, none, a title of 200 characters, one photo, 200, empty, not available; 1440 and 375 px, en and ru, light and dark. **Commit** `feat(web): a page of an album for friends`

### Task 9: The friends' viewer

**Files:** Create: `shared-album/src/feature/guest-viewer.page.{ts,html,scss,spec.ts}`, `src/data-access/guest-viewer.store.ts`. Modify: `shared-album.routes.ts`, strings.

**Interfaces:** `GuestViewerStore`: `{ status: 'loading' | 'ready' | 'missing' | 'error'; view: GuestView | null; open(secret, id): Promise<void> }`. Hooks: `guest-viewer`, `guest-date`, `guest-download`, `guest-close`, `guest-previous`, `guest-next`.

A child of `s/:secret`, so that the page stays scrolled beneath, as the album's viewer. `MediaView` with `StageGestures` (`photo` false: swipes page, and a pinch is the browser's). The date is `formatTaken`; Download is a link to `…/file`. Keys: arrows and Esc. Closing goes back in history when it was opened from the grid, else to the album; focus returns to the tile.

Strings `shared-album.viewer.*`: `close` Close / Закрыть, `previous` Previous / Предыдущее, `next` Next / Следующее, `download` Download / Скачать, `gone` This photo is no longer here / Этого фото здесь больше нет, `toAlbum` To the album / К альбому.

- [ ] **Step 1: Write the failing tests**
```ts
it('pages by arrows, keys and swipes, and stops at the ends', …)
it('opens from its address alone', …)                        // neighbours from the API; closing leads to /s/<secret>
it('downloads the file of the link', …)                      // href /api/v1/links/<secret>/items/<id>/file
it('shows no date when there is none', …)
it('says when a video is still processing or cannot be played', …)   // and Download stays
it('says when a photo is gone, and when the album is', …)    // item 404 and album 200: `gone` with a way back, the grid read again; album 404: not available
```
- [ ] **Step 2: Run; expect FAIL. Implement.**
- [ ] **Step 3: Run; expect PASS.** Look at a photo, a portrait one, a video, a broken preview and both messages, 1440 and 375 px. **Commit** `feat(web): a viewer for friends`

### Task 10: Downloading the album

**Files:** Create: `shared-album/src/data-access/zip-wait.ts` and its spec, `src/ui/prepare-zip.dialog.{ts,html,scss}`, `src/feature/download-album.spec.ts`. Modify: `shared-album.page.*`, `album-cover.*`, strings.

**Interfaces:**
```ts
/** Provided on the route. Every 2 s (POLL_MS): `zip(id)` while it has one, `prepareZip` while told `waiting` or `outdated`. */
class ZipWait {
  readonly state: Signal<'idle' | 'queued' | 'building' | 'failed' | 'tooLarge' | 'missing'>;
  readonly progress: Signal<{ done: number; total: number }>;
  start(secret: string): Promise<void>;   // ready → OPEN_DOWNLOAD(zipUrl), then idle
  stop(): void;                           // also when the page is left; the server goes on
}
```
Hooks: `download-album`, `zip-progress`, `zip-cancel`, `zip-retry`.

Strings `shared-album.zip.*`: `download` Download album / Скачать альбом; `title` Preparing the album / Готовим альбом; `text` The download will start by itself. / Скачивание начнётся само.; `queued` Waiting in line… / В очереди…; `progress` {done} of {total} / {done} из {total}; `cancel` Cancel / Отмена; `failed` Couldn't prepare the album / Не удалось подготовить альбом; `retry` Try again / Попробовать ещё раз; `tooLarge` The album is too large to download whole. Photos can be downloaded one by one. / Альбом слишком большой, чтобы скачать его целиком. Фото можно скачивать по одному.

- [ ] **Step 1: Write the failing tests**
```ts
it('downloads at once what is ready', …)                     // one POST, no dialog left open
it('waits with the progress, then downloads', …)             // queued → 30 of 48 → ready: OPEN_DOWNLOAD once
it('asks anew when the album changed', …)                    // outdated → POST → another id; waiting (id null) → POST again after 2 s
it('goes on after a moment offline', …)
it('offers to try again when it failed', …)
it('Cancel only stops waiting', …)                           // no request, no download later
it('says when the album is too large', …)                    // tooLarge: text in place of the button; 422 later: the same text
it('has no button for an empty album', …)
it('says when the link was closed meanwhile', …)             // 404 → not available
```
- [ ] **Step 2: Run; expect FAIL. Implement.**
- [ ] **Step 3: Run; expect PASS.** Look at every state of the dialog, 1440 and 375 px, en and ru. **Commit** `feat(web): friends download the whole album`

### Task 11: End to end, documents, a last look

**Files:** Create: `apps/web-e2e/tests/album-links.spec.ts`. Modify: `apps/web-e2e/support/fixtures.ts` (the scope `shared-album`), `CLAUDE.md`, `docs/architecture/{authentication,backend,frontend}.md`, `docs/design/README.md`, `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`, the spec's status.

- [ ] **Step 1: Write the scenarios** (en and ru):
  - A member uploads three photos, shows two to the family, puts all three in a family album and opens it. A context without a session opens the copied address: two photos, no family name, `lang` of the browser. It pages in the viewer, downloads one (the uploaded bytes), then the album: `zipEntries` holds the two files.
  - Another member sees the mark and no menu item. The author replaces the link: the old address says not available, the new one works. They close it: not available after a reload, and the next photo in the open viewer says so.
  - `watchOutside` stays empty, and no request but the page's own carries the secret in `Referer`.
- [ ] **Step 2: Run** `pnpm e2e` for this file, then the whole suite. Expected: PASS in both languages.
- [ ] **Step 3: Update the docs**, in the present tense, as the code is:
  - `CLAUDE.md`: a private asset is seen by its owner alone, except in a private album its author opened by link; guest routes are `/links/:secret/*` only, show what `guestAssets` gives, and the secret goes into no log or audit event.
  - `authentication.md`: guest access, and the matrix row "Open an album by link: owner and admin any family album, member their own, viewer no (an author may still close)".
  - `backend.md`: both tables, the lookup policy, routes, the ZIP's states, jobs and cleanup. `frontend.md`: `/s/:secret`, the feature, `PICTURE_SOURCE`.
  - `docs/design/README.md`: Show to friends / Показать друзьям; Open by link / Открыт по ссылке.
  - The roadmap: step A16; in A5, for its second half: the proxy's rate limit covers `/api/v1/links/*`, and its log keeps neither the path of `/s/*` and `/api/v1/links/*` nor a `Referer` with them.
- [ ] **Step 4: Look** at 1440 and 375 px, Compact and Large, en and ru, light and dark: the whole way from the menu to the closed link. Fix and look again until clean.
- [ ] **Step 5: Run everything**: `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` (unsharded), `pnpm openapi && pnpm api-client:build` with a clean `git status`. Expected: all pass, no stale file.
- [ ] **Step 6: Commit** `test(e2e): an album for friends by a link` and `docs: albums for friends by a link`
