# A6b: Private and family

Archive roadmap step A6 is split in three: A6a trash (merged, PR #18), **A6b** private / family (this design), A6c members (change role, remove member, a leaving member's files, the deferred 6b minors).

## Intent

Every asset already has `visibility` (`private` / `family`), and the server already hides a private asset from everyone but its owner (`visibleAssets` in `apps/api/src/modules/assets/visibility.ts`: timeline, summary, viewer, neighbours, previews, trash, the "already exists" answer). But every upload is created `family` and nothing can change it, so the archive cannot yet hold anything a person does not want the whole family to see.

The owner's decision: **new uploads are private by default**, and making them family must be simple. A person's archive is then also their own copy of their photos, and they decide what the family sees. What relatives will keep private is not known yet; the design keeps the rules simple and leaves filters and per-device rules for later.

Success: a member drops 40 photos on the timeline; nobody else sees them; the end-of-upload message says "40 uploaded · Show to family"; one tap later every family member sees them, and Undo would hide them again.

## Goals

- Uploads become private.
- A visibility toggle in the viewer, and in the timeline selection bar.
- "Show to family" in the end-of-upload message and in the upload page's finished summary, for the files that batch uploaded.
- A lock mark on private tiles, and "Visible to: only you / the whole family" in the viewer's information panel.
- An Undo after every visibility change; an audit event per changed asset.

## Non-goals

- Filters ("last import", "my private files", "new uploads"). The owner expects them later; until then the end-of-upload button is how a batch is shared.
- Choosing the visibility before an upload, or a remembered default per person or device; rules for the native app's camera-roll sync (A9).
- Sharing with some members only. Visibility stays two-valued.
- Changing visibility of items in the trash, or of documents and albums (they do not exist yet).

## Anti-goals

- Anyone but the owner of an asset changing its visibility. An admin may delete a member's family asset (A6a), but must never hide it from the family or reveal a private one.
- A response that reveals anything about another member's private asset (its existence or id), including through a visibility request that names it.
- Turning existing family assets private: everything uploaded before A6b stays `family`, since the family has already seen it.
- A confirmation dialog in front of a visibility change: it is reversible, and Undo is the safety net.

## Rules (agreed with the owner)

- **Default:** an asset created by an upload is `private`. Existing assets are not migrated.
- **Who changes it:** only the asset's owner, whatever their role, and only while the asset is live (not in the trash). Viewers cannot upload, so they own nothing and never see the controls.
- **Batch:** at most 500 ids per request, all or nothing like delete (`POST /assets/delete`): one id that fails fails the whole request. Another member's family asset (which the caller sees) is `403 FORBIDDEN`; an id the caller cannot see (another member's private asset, another family's, unknown) or a deleted one is `404 NOT_FOUND`, so someone else's private asset is indistinguishable from a missing one.
- **Undo:** reverts only the assets the request actually changed (an asset already at the target visibility is left alone and not reported as changed).
- **End of upload:** "Show to family" makes family the assets created or reached by that batch's uploads that ended `done`; files answered as duplicates (already in the archive) are not touched.

## Approaches

The building is settled by what exists; the choices were about where the owner shares a batch:

1. **"Show to family" in the end-of-upload message** (chosen): the decision is made when the person sees what uploaded, in one tap for the whole batch. The upload page's finished summary repeats the button, so a missed snack-bar is not the only way.
2. **Choose before uploading** ("Upload as: private / family" on the upload page, remembered): no step afterwards, but a drop on the timeline does not show the choice, so files go up the wrong way unnoticed. Rejected for now.
3. **Only the viewer and the selection:** the minimum, but uploads land at their capture dates across many months and there is no filter yet, so finding a batch is laborious. Kept as the per-item tool, not the batch one.

For the API, one batch route mirroring `POST /assets/delete` was the only sensible shape: the selection, the end-of-upload button and the viewer (a batch of one) all use it.

## Server (`apps/api`)

- **Upload:** `verify-upload.ts` inserts the new asset with `visibility: 'private'`. When the upload reaches an asset the owner already has (the `ownAsset()` path), that asset keeps its visibility.
- **`POST /assets/visibility`** `{ ids: string[], visibility: 'private' | 'family' }` → `{ changed: string[] }`. Needs `asset:update` (owner, admin, member); the service additionally requires `owner_id = caller` for every id, and every id live and visible to the caller, inside one `FamilyDb.run` transaction, rows locked (`for update`). It sets `visibility` and `updated_at`, and writes an `audit_event` `asset.visibility` per changed asset with params `{ from, to }`. Errors as delete's: `400 INVALID_REQUEST` (empty, over 500, duplicates, bad uuid or value), `403 FORBIDDEN` (a visible asset the caller does not own), `404 NOT_FOUND` (not visible, or deleted). `operationId: setAssetVisibility`.
- **Timeline items and details** gain `visibility` and `canChangeVisibility` (`owner_id = caller` and live). Additive to `/api/v1`; regenerate `openapi.json` and the api-client.
- **Upload status** already returns `assetId` for `done`; the client collects them.
- Docs: `backend.md` (the route, the default, the audit action), `authentication.md` unchanged in substance.

## Web

- **Tile** (`PhotoTile`, `@swarm-keeper/web-ui`): a small lock icon in a corner when `visibility === 'private'`, with an accessible label "Private". Only the owner ever sees private tiles, so the mark means "the family does not see this".
- **Viewer:** a toolbar button, shown when `canChangeVisibility`: "Show to family" (people icon) on a private asset, "Make private" (lock icon) on a family one. The information panel gains "Visible to: only you" / "Visible to: the whole family".
- **Selection bar** (timeline): when every selected item has `canChangeVisibility`, it shows "Show to family" if any selected item is private and "Make private" if any is family. With another member's item selected, neither shows (as Delete hides when one item cannot be deleted).
- **End of upload:** the end-of-run message (A3 follow-up) gains the action "Show to family" when the run uploaded at least one asset that is still private; the upload page's finished summary shows the same button. It sends the run's `done` asset ids (in requests of 500).
- **After every change:** a snack-bar "N items are now visible to the family · Undo" or "N items are now private · Undo" (ICU plurals, en + ru), Undo sends the opposite visibility for `changed`. The timeline store updates the items locally (no reload); the viewer updates its details.
- Texts in `i18n/gallery` and `i18n/upload`, en + ru. Docs: `frontend.md`.

## Tests

- API integration: uploads are private; the owner shares and hides; a member cannot change another member's family asset (403), cannot name another's private asset (404, same body as an unknown id); an admin cannot change a member's family asset (403); deleted assets are refused; unchanged ids are not reported; audit rows written; viewers lack `asset:update` (403). The auth tests listed as never-skip stay as they are.
- Web unit: the store's local update and Undo, the selection bar's buttons by `canChangeVisibility` and current visibility, the viewer button and panel line, the lock mark, the end-of-upload action with only `done` ids.
- Playwright (en + ru): a member uploads a photo, a second member does not see it; the first shares it from the end-of-upload message and the second sees it; the first makes it private in the viewer and Undo shares it again.

## Left to the builder

- The exact icons (from the Material Symbols set via `libs/web/ui/icons.json`) and the lock's placement against the existing check ring and video duration badge.
- Whether the end-of-upload action uses the run result already passed to the message or a list the queue keeps for the last run.
- Known limit carried from A2: a thumbnail URL another member's browser already received keeps working until its presigned link expires (under an hour) after an asset is made private.
