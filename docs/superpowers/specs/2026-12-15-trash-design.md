# A6a: Trash

Archive roadmap step A6 is split in three: **A6a** trash (this design), **A6b** private / family, **A6c** members (change role, remove member, a leaving member's files, the deferred 6b minors).

## Intent

Nothing can be deleted today: an upload made by mistake stays in the family's timeline unless the operator edits the database. Before relatives join, everyone must be able to remove their own mistakes, including a whole batch right after a large upload, and nothing must be lost to a slip of the finger. The design system's principle 3 sets the tone: "Nothing gets lost. Deleting goes to the trash with an undo."

Success: a member selects a dozen tiles in the timeline, deletes them, sees "12 photos moved to trash · Undo", and can bring them back from the Trash screen for 30 days; after that they are gone for good, with their bytes when nothing else uses them.

## Goals

- Selecting several assets in the timeline, and deleting them.
- Deleting from the viewer (button and the Delete key).
- An undo message after every delete.
- The Trash screen: browse, restore, delete forever, empty.
- A nightly purge of items deleted more than 30 days ago, removing unreferenced bytes and every derivative.
- Audit events for delete, restore and permanent delete; tombstones for permanent deletes.

## Non-goals

- The private / family toggle (A6b) and member removal (A6c). The selection built here is reused by them.
- Selecting by dragging a rectangle, range selection with Shift, "select the whole month". Shift-click may come later.
- A storage usage screen.
- Deleting albums or documents (they do not exist yet).

## Anti-goals

- A delete that reveals anything about another member's private asset (its existence, its id).
- A permanent delete that leaves bytes in storage, or deletes bytes still used by another asset.
- A confirmation dialog in front of every ordinary delete: the undo is the safety net. Only "Delete forever" and "Empty trash" ask with a danger dialog, since they cannot be undone; deleting a selection of two or more items asks a plain "Move N items to the trash?" (added after the owner tried it: a stray tile in a selection is easy to miss), while one item, in the timeline or the viewer, goes at once.

## Rules (agreed with the owner)

- **Who deletes:** a member deletes their own assets (`asset:delete`). Admins and owners also delete other people's family assets (`asset:manage`). Nobody can see, so nobody can delete, another member's private asset. Viewers cannot delete.
- **Delete is soft:** `asset.deleted_at` is set. A deleted asset disappears from the timeline, the viewer, neighbours, previews and the "already exists" answer, as it already does through `visibleAssets`.
- **Trash contents:** a member sees the assets they own that are deleted. Admins and owners also see every deleted family asset, whoever deleted it. A deleted private asset is seen only by its owner.
- **Restore:** whoever sees an item in their trash may restore it. It returns to the timeline at its place by capture date.
- **Delete forever / Empty trash:** admins and owners only (`archive:purge-trash`), each behind a confirmation. Members can only restore; what they leave expires by itself.
- **Expiry:** 30 days after `deleted_at`. The trash shows how many days each item has left.
- **Re-uploading a file that is in your trash** uploads it as new (it appears in the timeline), and the copy in the trash is removed at the same time (the trashed asset is purged), so there are never two of the same file for one owner. When the same bytes are also in another member's live family asset, the upload answers "already in the archive" as today and nothing is uploaded; the trashed copy then stays restorable and expires as usual.
- **Restoring when a live copy exists** (the owner uploaded the same bytes again after deleting, before the purge ran): the restore drops the trashed copy instead and reports the item as already in the archive. The live unique index `asset_owner_blob_live_unique` (`family_id, owner_id, blob_id` where not deleted) is never violated.

## Approaches

Building this follows the architecture already written down (`backend.md` §6: soft delete with `deleted_at`, a job deletes after 30 days), so one way is sensible; the alternatives considered:

1. **Soft delete on the server at once, undo calls restore** (chosen). The delete is real the moment it is made, so it holds if the tab closes; undo is the same restore the Trash screen uses.
2. **Delay the delete in the browser until the undo message goes away.** No restore call for undo, but a closed tab or a lost connection loses or half-applies the delete, and other devices see it late. Rejected.
3. **A separate trash table the rows move into.** Every query that reads assets would need to know about two tables, and ids would change on restore. Rejected; `deleted_at` already exists and `visibleAssets` already filters on it.

## Design

### Schema

- `tombstone` (archive table, RLS via `enable_family_rls`): `id`, `family_id`, `entity_type` (`asset`), `entity_id`, `deleted_at`. Written when an asset is deleted forever, for the future sync (A9). It is not exposed by any route in A6a.
- `asset.deleted_by` (`uuid`, nullable, references `user`, `on delete set null`): who moved it to the trash. Cleared on restore.
- An index for the purge and the trash list: `(family_id, deleted_at)` where `deleted_at is not null`.
- `updated_at` is bumped on delete and on restore (synced table).

### API (additive, under `/api/v1`)

- `POST /assets/delete` `{ ids: string[] }` (1 to 500 ids) → `{ deleted: string[] }`. All or nothing: if any id is not visible to the caller, not live, or not deletable by them, the call fails with `404 NOT_FOUND` or `403 FORBIDDEN` (`{ code, params: { id } }`) and nothing is deleted. One `audit_event` per asset (`asset.delete`) in the same transaction.
- `POST /assets/restore` `{ ids: string[] }` → `{ restored: string[], alreadyLive: string[] }`. Ids must be in the caller's trash (as defined above), else `404 NOT_FOUND`. `audit_event` `asset.restore` per asset.
- `GET /trash?cursor=&limit=` → `{ items, nextCursor }`, newest deletion first; each item has the timeline item's fields plus `deletedAt`, `expiresAt`, `deletedBy` (`{ name }` or null). Paged like the timeline (keyset on `deleted_at, id`).
- `POST /trash/purge` `{ ids: string[] }` and `POST /trash/empty` (no body): admins and owners (`archive:purge-trash`). They delete forever now: the same work as the expiry job, for the given ids or for everything in the caller's trash. The scope is exactly what `GET /trash` shows the caller, so another member's deleted private assets are never reached (they leave only by expiry), and the confirmation's count is the real count. `audit_event` `asset.purge` per asset (actor = the caller; the expiry job writes them with no actor).
- Previews of trashed assets: `GET /assets/:id/thumb` is allowed for an asset in the caller's trash, so the Trash screen shows thumbnails. Details, the viewer, original download and video stay live-only.
- All routes need a session and a family (`@RequirePermission`), run in `FamilyDb.run`, and are in `openapi.json` with `operationId`s.

### Purge (permanent delete)

One service used by the nightly job, `trash/purge` and `trash/empty`:

1. In one transaction per asset batch: delete the `asset` rows, write `tombstone` and `audit_event` rows.
   (`photo_meta` goes with its blob in step 2.)
2. For each affected blob with no remaining asset (live or trashed): delete its `blob_derivative` rows and the `blob` row, and record the storage keys to delete (the original's `storage_key` and every derivative's `storage_key`, `video_720.mp4` included).
3. After the commit, delete those objects from storage. A storage failure is logged and retried by the next nightly run from a list it can find again (the builder chooses how: an `orphan_object` table, or a sweep comparing keys); bytes must not stay forever.

A blob being processed or transcoded when it is purged: the job finds the blob gone and stops without error.

The nightly job `trash.purge` is scheduled like `upload.cleanup`, runs per family as the system actor, and purges assets with `deleted_at < now() - interval '30 days'`.

### Upload interaction

At upload complete (`verify-upload.ts`), when the owner already has a trashed asset on the same blob, that trashed asset is purged in the same transaction (asset row, tombstone, audit `asset.purge` with the uploader as actor); the blob stays since the new asset uses it. The "already exists" check keeps ignoring trashed assets.

### Web

**Selection in the timeline** (`gallery`):

- A check circle appears on a tile on hover (pointer) and is always shown once anything is selected. On touch, a long press starts selection; afterwards a tap toggles.
- While anything is selected, the header turns into a selection bar: ✕ (clear), "Selected: 12", and the actions the caller may take on all of them. A6a has one action, Delete; it is shown only if the caller may delete every selected asset (own ones, or `asset:manage`).
- Esc clears the selection. Selection survives scrolling and paging; it is cleared after an action.
- The selection lives in the timeline store (a set of ids), so A6b and A7 add actions to the same bar.

**Viewer:** a Delete button beside Download (only when the caller may delete this asset) and the Delete key. After deleting, the viewer shows the next asset (or the previous one at the end, or closes when none is left).

**Undo message:** a snackbar "N photos moved to trash · Undo" (ICU plural, photos and videos counted together as items when mixed), about 8 seconds. Undo calls restore and puts the tiles back.

**Trash screen** (`libs/web/features/trash`, route `/trash`, members and above): a link in the profile menu. The screen is a grid of tiles grouped by deletion day, newest first, each tile with "N days left". Selecting works as in the timeline; the bar offers Restore, and Delete forever for admins and owners. "Empty trash" (admins and owners) sits at the top. Both permanent actions confirm in a dialog styled `danger`, naming how many items will be deleted forever. An empty trash shows a short explanation of the 30 days. Trash tiles do not open the viewer in A6a.

All texts in en and ru, ICU plurals, no layout with fixed widths, tokens only.

### Tests

- API: delete own; a member cannot delete another member's family asset (403); admin can; another member's private asset is 404 for everyone; a viewer cannot delete; all-or-nothing; restore; restore with a live copy; trash contents per role; purge removes the blob and every derivative object (including `video_720`) only when unreferenced; purge keeps a blob used by another asset; tombstone and audit rows; the expiry boundary at 30 days; re-upload of a trashed file purges the trashed copy; RLS: another family's ids are 404.
- Web unit: the selection (toggle, clear, Esc, long press), the bar's Delete visibility by permission, the undo flow, the trash store.
- Playwright (en and ru): select two tiles, delete, undo, delete again, open the Trash, restore one; an admin empties the trash; a viewer sees no checkboxes.

### Docs

`backend.md` (§5 tables `tombstone` and `asset.deleted_by`, §6 trash rules, §9 the routes), `frontend.md` (selection, the trash screen), the roadmap (A6 split into A6a/A6b/A6c).

## Settled after the builder check (my calls)

- Purge and empty reach only the caller's visible trash (above); private assets of others are never purged early.
- Re-uploading trashed bytes that also exist in another member's family asset is answered "already in the archive" (above).
- Timeline items and asset details gain what the web needs to show Delete only where allowed (e.g. a `canDelete` flag or the owner id); tile, justified layout and selection UI shared by the timeline and the trash move into `libs/web/ui`, since features never import each other.
- A selection is sent in chunks of at most 500 ids.
- Purge locks the blob like processing does, so a purge and a verify or processing job on the same bytes never interleave.

## Left to the builder

- The exact snackbar duration and position, and the long-press delay.
- How storage deletions that fail are found again (see Purge, step 3).
- The batch size of the purge transaction.
- Whether the timeline store refetches or removes tiles locally after delete and undo (locally is preferred; the result must match a refetch).
