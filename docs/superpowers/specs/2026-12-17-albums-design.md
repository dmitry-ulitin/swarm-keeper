# A7 Albums: design

## Context

A6 is done (trash, private/family, member lifecycle, settings); A5 waits for the NAS. The owner picked A7 albums as the next roadmap step. Albums let the family gather the photos of one event ("Отпуск 2025", "Свадьба Ани") from what different members uploaded. Today `apps/api/src/modules/albums` is an empty module, there are no `album`/`album_asset` tables, the permissions (`libs/shared/permissions`) already have `album: read/create/update/delete/manage`, and the web shell has no main navigation (brand + user menu only).

## Decisions

**Owner's decisions**
- An album is **family** (seen by the whole family, viewers included) or **private** (seen only by its author; admins and owners don't see it either). It works like the private/family switch on photos.
- **Family album:** anyone who can upload (member, admin, owner) can add their own photos and the family's shared photos to it.
- **Adding your own private photos to a family album** asks: "N of them are visible only to you. Show them to the family?" with [Show and add] / [Add, keep private]. Nothing becomes visible without the owner knowing.
- **Family → private** is allowed only while every photo in the album was added by the author. Otherwise the server refuses (`ALBUM_HAS_OTHERS_PHOTOS`) and the UI explains why.
- **Private → family:** if the album holds the author's private photos, the same "show them to the family?" question appears.
- **Cover:** automatic by default (the first photo added that the viewer can see). The album's author, and admins and owners on family albums, can pick another one with "Make cover" in the album's viewer. When the chosen cover is private or in the trash for a given viewer, that viewer sees the automatic one.
- **Approach Б′:** the album page and its store are separate (like Trash). They share `PhotoTile`, `justify` and a configurable selection bar. The viewer is one component for the timeline and albums, with a "source" for paging.

**Claude's calls (correctable)**
- **Rights.** Creating an album or adding photos to a family album needs `album.create` (member+). Rename, change the cover or delete an album needs `album.update`/`album.delete` on your own albums, or `album.manage` on others' family albums. Only the author switches an album's visibility. `share` is ignored when adding to a private album. A photo can be removed from an album by whoever added it, by the album's author, or by `album.manage`. Only the author touches a private album.
- **What goes in.** You can add photos you can see: your own (private or family) and the family's shared photos. Adding a photo that is already there is a no-op. Only photos and videos (`kind in (photo, video)`), the same as the timeline.
- **Order.** Inside an album, oldest first by `sort_at` and then `id` (story order). There are no month headings. The album list shows the newest albums first (`created_at desc`).
- **New album.** The default visibility is **family**. The title is required, trimmed, 1–200 chars, and typed by people, so it is never translated.
- **Trash and privacy.** A photo in the trash vanishes from every album and comes back on restore (filtered by `visibleAssets`, no row changes). A purged photo's `album_asset` rows go with it (`on delete cascade`). A photo made private stays in the album, visible only to its owner.
- **Deleting an album** removes the album and its links, never the photos. A confirm dialog asks first.
- **Member leaves or is removed.** Their family albums stay with the family, and admins and owners manage them. Their private albums are hidden (`album.hidden_with_member_at = now`). They come back if the member returns (same hook as `restoreMemberFiles` in `apps/api/src/modules/identity/member-files.ts`), and the nightly purge erases them after `TRASH_DAYS`, with a tombstone.
- **Navigation.** The shell header gets "Photos | Albums" links (`/` and `/albums`), and "Albums" is active on `/albums/**`.

## Approaches considered

- **A. One page with a source.** The timeline page and its store would also serve albums. One grid, but the two diverge (timeline: year scrubber, virtual scroll, drop-to-upload, moving processing tiles; album: header, cover, remove, visibility, later manual order), so the page would fill up with "if album" branches. Rejected.
- **Б′. Separate album page, shared viewer (chosen).** About a hundred lines of paging and selection logic written twice, in exchange for two simple pages. The viewer stays one component, because "look at one photo" means the same thing everywhere.
- **В. The whole album in one request.** Slow for big albums (2000 photos at a wedding) and behaves differently from the timeline. Rejected.

## Data (one migration + `pnpm db:types`)

- `album`: `id` uuidv7, `family_id`, `author_id`, `title`, `visibility` (`private`|`family`), `cover_asset_id` null → `asset` `on delete set null`, `hidden_with_member_at` null, `created_at`, `updated_at`. `select enable_family_rls('album')`. Index `(family_id, created_at desc)`.
- `album_asset`: `id` uuidv7, `family_id`, `album_id` → `album` `on delete cascade`, `asset_id` → `asset` `on delete cascade`, `added_by`, `added_at`, `updated_at`. Unique `(album_id, asset_id)`, index `(asset_id)`. `select enable_family_rls('album_asset')`.
- Widen the `tombstone.entity_type` check to `('asset','album','album_asset')`. Deleting an album writes an `album` tombstone, and removing photos writes `album_asset` tombstones.
- Audit events in the same transaction: `album.create`, `album.rename`, `album.visibility`, `album.cover`, `album.delete`, `album.add` / `album.remove` (one event per request, asset ids in `params`).

## API (`apps/api/src/modules/albums`, under `/api/v1`, every route with `operationId`, schemas in `openapi.ts`, errors via `@ApiErrors`)

| Route | What |
| --- | --- |
| `GET /albums` | The albums the caller sees: id, title, visibility, authorId, coverAssetId (resolved for the caller), count (photos the caller sees), createdAt, `canEdit`, `canDelete` |
| `POST /albums` `{title, visibility}` | Create |
| `GET /albums/:id` | Header: the same fields as a list item |
| `PATCH /albums/:id` `{title?, visibility?, coverAssetId?}` | Rename, switch visibility (`ALBUM_HAS_OTHERS_PHOTOS`), set the cover (it must be in the album and visible to the caller) |
| `DELETE /albums/:id` | Delete the album |
| `GET /albums/:id/assets?cursor=` | Pages of 200 in the timeline's item shape, plus `canRemove` per item |
| `POST /albums/:id/assets` `{assetIds, share}` | Add. When `share` is true, the caller's own private photos among them become family in the same transaction (reuse the A6b visibility service). Returns `{added, alreadyThere}` |
| `POST /albums/:id/assets/remove` `{assetIds}` | Remove (the trash routes use this POST style) |
| `GET /albums/:id/assets/:assetId/neighbors` | Neighbours in the album's order (`previous` older, `next` newer) among the photos the caller sees, plus `canRemove` and `isCover`. In the albums module, so assets never depends on albums (decided while building, replacing `?album=` on the assets route) |

- An album the caller can't see answers `ALBUM_NOT_FOUND` (404), whether it's another family's, someone's private album, or a hidden one. All work goes through `FamilyDb.run` and `visibleAssets` (`apps/api/src/modules/assets/visibility.ts`, exported through the assets `index.ts`).
- The albums module depends on assets and identity, never the reverse. The member-leave/return hooks in identity update the `album` table directly, as `member-files.ts` does for `asset`.
- Afterwards: `pnpm openapi && pnpm api-client:build`.

## Web (`libs/web/features/gallery`, per `frontend.md`: "gallery: timeline, albums, photo viewer")

- **Routes:** `/albums` (list) and `/albums/:id` with child `photos/:assetId` (the viewer over the album, like the timeline). `AlbumsStore` and `AlbumStore` are provided on their routes.
- **Albums page:** a grid of cards (cover, title, "N photos" as an ICU plural, a lock for private ones), "New album" behind `*skCan="['album','create']"`. Empty state from the `EmptyState` component.
- **Album page:** a header (title, count, visibility, a menu with Rename / Make private or family / Delete according to `canEdit`/`canDelete`), a justified grid of `PhotoTile`s, paging at the end of the list, and selection with the shared selection bar: Remove from album (`canRemove` on every selected item), Delete (to the trash), Show to family / Hide.
- **Selection bar:** made configurable (the page passes which actions it shows). The timeline adds **Add to album**.
- **Viewer:** the `ViewerStore` gets a source (`family` | `album:<id>`) from the route, and neighbours come from the album's neighbours route. In both places: **Add to album**. Inside an album: **Remove from album** and **Make cover** (when allowed).
- **Add-to-album dialog** (gallery `ui`): the albums the caller can add to (family albums plus their own private ones), with "New album…" inline (title + visibility). The private-photos question runs before adding to a family album. The snack says "Added to «X»" with an Open action.
- **Album dialogs:** create/rename (Signal Forms), confirm delete, and the refusal text for `ALBUM_HAS_OTHERS_PHOTOS`. All strings go in `i18n/gallery/en.json` + `ru.json`.
- **Shell:** "Photos | Albums" in the header, with tokens only and no fixed widths.

## Docs to update in the same change

`backend.md` (tables, routes, tombstone types), `authentication.md` (the album rights above), `frontend.md` (routes, viewer source), the roadmap (A7 done), and the glossary if new terms appear ("Make cover").

## Left to the builder

The SQL for the per-caller cover and count (a lateral or window query), the cursor format (copy the timeline's), how the viewer reads its source from the route, the card size tokens, and whether the remove/add dialogs reuse `ConfirmTrashDialog`'s pattern.

## Tests

- API: create, list and see by role and visibility; a viewer can't create or add; someone else's private album is 404; another family's album is inaccessible; adding with `share` flips only the caller's private photos; family→private is refused when others added photos; a trashed photo disappears and comes back on restore; a purge cascades; cover fallback per caller; neighbours in an album; audit and tombstones are written; leave/return hides and restores private albums; the nightly purge erases them.
- Web unit: the stores (paging, selection, remove), the dialogs, the viewer source.
- e2e (en + ru): create an album from a timeline selection (with the private question), open it, page through it in the viewer, make a cover, remove a photo, switch visibility, delete the album.
- UI verification per CLAUDE.md: `/albums` (empty, list, long titles), `/albums/:id` (empty, selection, menu), the add dialog, the viewer in an album, and the shell nav, at 1440 and 375, light/dark and large mode.

