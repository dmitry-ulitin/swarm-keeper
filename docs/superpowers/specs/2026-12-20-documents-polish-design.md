# A8a+. Documents polish — design

December 20, 2026. Status: approved by the owner in conversation (December 20, 2026); this document writes it down. A8b (OCR and full-text search) waits until this step is merged. It goes ahead of A8b because of the owner's decision on December 20, 2026: improve what A8a built first.

## Intent

A8a shipped documents, people and tags. Its follow-ups (PR #26) include several rough edges a family member meets in daily use. This step fixes those and adds tag rename and merge, so a misspelt or duplicate tag can be cleaned up before OCR arrives.

## Goals

1. **A PDF goes to Documents wherever it is dropped.** Dropping a PDF on the timeline or `/upload`, or picking one with the header's Upload button, uploads it as a document. Photos and videos in the same drop go to photos as before. The header Upload button's `accept` gains `application/pdf`.
2. **Skipped files are explained where they were dropped.** The end-of-run message counts skipped files with a reason that fits the place: on the timeline and `/upload`, "not photos, videos or PDFs"; in Documents, "not PDFs or images". When nothing in a drop can be uploaded, the message shows at once, because no run starts. The `/upload` summary line uses the same wording. Archives keep their own message.
3. **"Show to family" never disappears.** When a run also has files to look at (failures, or photos that could be documents), the end-of-run message offers both **Show to family** and **Details**, through the existing two-action `ActionSnackBar` (web-ui).
4. **Undo in the viewer does not pull the user back.** For both Undo actions in the viewer (Make a document, and Delete to trash), Undo restores the item and reloads the list beneath. It goes back to the restored photo only while the viewer is still open.
5. **Tags page: rename and merge.** `/tags`, next to People (a "Tags" link in the Documents header, like "People"), lists the tags the caller sees with their document counts. A member and up can rename a tag. Renaming to a name that matches another tag (case-insensitively) is a merge, confirmed in a dialog ("Merge into «Паспорт»?"). A case-only rename just changes the spelling.

## Non-goals

- Namesakes (adding a second person with an existing name): a separate step, at the owner's request.
- Renaming tags anywhere else (chips, document page): later, if wanted.
- Deleting a tag outright: removing it from its documents still makes it vanish.
- Gluing several photos into one document: its own step, since it needs a document made of several files.

## Rules

- **Rename scope:** a rename changes the tag on every document the caller sees. For a member and up, that is exactly the set they may edit (`mayEditDocument`): their own documents, and the family's. Other members' private documents keep their tag and spelling. The caller cannot see those documents, so they must not change them, and the response must not reveal that they exist.
- **Rights:** `asset:create` (member and up), the same right as describing a family document. Viewers see the page without the rename action.
- **Merge:** the links move to the target tag. A document that carried both keeps one link, with the target's spelling.
- **Sync and audit:** every changed document gets `asset.updated_at` bumped. One `tag.rename { from, to, count }` audit event is written in the same transaction (`target_type` `tag`, the source tag's id).

## API (additive)

- `POST /api/v1/documents/tags/rename` `{ from, to }`. Both are trimmed names (1–100 characters, the same rule as `tagNames`), and `from` is matched case-insensitively. Answers `{ name, count }`, where `count` is the number of documents changed.
- Errors:
  - `404 TAG_NOT_FOUND`: no document the caller sees carries `from`.
  - `403 FORBIDDEN`: the caller lacks `asset:create`.
  - `400 INVALID_REQUEST { field }`.
- `operationId` `renameDocumentTag`. Regenerate the OpenAPI spec and the api-client.

## Web

- Upload queue: `mimeFor` accepts PDFs without `kind`, and the queue marks each such file as a document. The run result carries a skipped count and the place it came from, so the end-of-run message can use the right reason.
- `upload-indicator`: when there is something to share and something to look at, the message uses `ActionSnackBar` with Show to family and Details.
- `viewer.page`: the Undo handlers go back to the restored photo only while the viewer is alive (a destroyed flag, or the current URL is still the viewer's).
- `feature-documents`: `TAGS_ROUTES` (`/tags`), a `TagsPage` modelled on `PeoplePage`: a list with counts, a Rename dialog, and a merge confirmation. en/ru keys, no literal text, tokens only.

## Docs to update

`backend.md` (route, audit event), `authentication.md` (rename right), `frontend.md` (`/tags`, PDF drop anywhere), the roadmap (A8a+ inserted before A8b, namesakes noted as their own step).

## Testing

- API: rename and merge, case-only rename, another member's private document untouched and not counted, viewer refused, another family's tags not reachable, audit written, `updated_at` bumped.
- Web unit: the queue routes PDFs to documents without `kind` and counts skipped files per place; the indicator offers both actions; viewer Undo after leaving does not navigate; `TagsPage` rename, merge confirm and viewer state.
- Playwright (en + ru): drop a PDF on the timeline and find it in Documents; rename a tag into another, then see one chip.
- UI check per CLAUDE.md: `/tags` (empty, list, rename dialog, merge dialog, error), the two-action end-of-run message, at 1440 and 375 px.
