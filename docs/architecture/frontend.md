# Frontend architecture

November 21, 2026.

**Product: Swarm Keeper** — a family archive for photos and documents.

## Decision and foundation

The web client is Angular 22, built entirely on signals, with lazy-loaded features and shared libraries. The mobile app is a separate native app; it shares only the API with the web.

- **Angular 22.** Signal Forms, `resource` and `httpResource` are stable, OnPush is the default strategy, and the HTTP client uses Fetch. Angular 23 is planned for June 2027 (the move to a yearly cycle), so no major migrations until then.
- **Rules:** standalone components only, no zone.js, OnPush; state in signals; RxJS only for real streams (the upload queue); forms with Signal Forms.
- **No SSR.** The whole app sits behind sign-in; no SEO needed.
- **The mobile app is separate.** Phone auto-upload lives there. The web can freely use browser APIs (IndexedDB, Web Workers, File System Access) without Capacitor shims.
- **PWA without offline.** A manifest and icons (`swarm-keeper-app-icon`) so the web app can be added to the home screen. `ng add @angular/pwa`; the service worker caches only the app shell and offers to update when a new version ships. Data and previews are not cached: offline belongs to the native app.

## Layer diagram

Features load lazily; only the API is shared with the native app.

```mermaid
flowchart TD
    SHELL["App shell<br/>layout, navigation, family switcher, guards, upload progress"]
    subgraph FEAT["Features, lazy routes (+ search, people, trash, settings)"]
      G[Gallery]
      D[Documents]
      U[Upload]
      F[Family]
    end
    STORES["Feature stores<br/>SignalStore, httpResource"]
    UI["UI kit<br/>Angular Material"]
    CORE["Core<br/>auth, http, permissions from /me"]
    CLIENT["API client<br/>generated from OpenAPI"]
    NATIVE["Native app<br/>its own client from the same spec"]
    API["NestJS API /api/v1<br/>cookie for web, bearer for phone"]
    SHELL --> FEAT
    FEAT --> STORES
    FEAT --> UI
    FEAT --> CORE
    STORES --> CLIENT
    CLIENT --> API
    NATIVE --> API
```

Dependencies point downward only: features don't know about each other, and the native app shares only the OpenAPI spec and the API itself with the web.

## Repository structure and boundaries

The backend and the web app live in one monorepo (pnpm workspaces) so the API client and the permission matrix can't drift apart. The native app can live in a separate repository: its link to us is the published OpenAPI spec.

```
apps/
  api/                 NestJS
  worker/
  web/                 Angular
libs/
  shared/permissions/  ac, roles — shared by api and web
  web/api-client/      generated client
  web/core/            auth, http, config, error handling
  web/ui/              UI kit: buttons, dialogs, tiles, viewer
  web/features/
    gallery/           timeline, albums, photo viewer
    documents/
    upload/
    family/            members, invitations, roles
    people/  search/  trash/  settings/
```

Boundary rules:

- Each feature has three layers: `data-access` (store and API calls), `feature` (pages), `ui` (components with no store dependencies).
- Features don't import each other; shared code goes to `ui` or `core`.
- Boundaries are enforced by Sheriff.
- `web/api-client` is generated from the NestJS OpenAPI spec (e.g. `@hey-api/openapi-ts`); no hand-written DTOs, and CI fails if the client is stale.

## Data and state

There is no global NgRx Store: simple reads use `httpResource`, complex state lives in a SignalStore per feature.

| Case                                       | Tool                                   | Examples                                                       |
| ------------------------------------------ | -------------------------------------- | -------------------------------------------------------------- |
| Reading one entity or a short list         | `httpResource` in a component or store | Document card, member list, album                              |
| Large lists, selection, optimistic updates | NgRx SignalStore per feature           | Timeline loaded by month, multi-select of photos, trash |
| Long-running background processes          | App-level service + RxJS + IndexedDB   | Upload queue                                                   |
| Session, active family, permissions        | Signals in `AuthService` (core)        | Header, guards, permission directive                           |
| Forms                                      | Signal Forms                           | Invitation, editing document metadata                          |

Switching the active family resets every feature store and refetches `GET /me`. Stores are provided at the feature route level (`providers` in the lazy route), not in `root`, so leaving a page frees memory.

## Authentication and permissions on the web

The web app uses Better Auth's httpOnly cookie on the same domain as the API, and takes its UI permission list from `GET /me` — just like the native app.

- **`AuthService` (core)** wraps `createAuthClient` from `better-auth/client` (behind the `AUTH_CLIENT` port) and holds signals from `GET /me`: `signedIn`, `user`, `families`, `activeFamily`, `role`, `permissions`, `twoFactorRequired`. After sign-in it applies the member's `locale` and `uiSize`. `safeReturnUrl` keeps `returnUrl` on our own origin.
- **`canMatch` guards:** `authGuard` (has a session), `guestGuard` (no session: `/login`, `/reset-password`), `familyGuard` (a family is selected), `permissionGuard('member', 'create')` for admin pages.
- **The `*skCan="['asset', 'delete']"` directive** (`CanDirective`, `libs/web/core`; `sk` is the project prefix) hides buttons based on the permission list from `/me`. For "own" items (editing your own photo) it also takes `skCanOwnerId`, used once "own item" statements exist.
- **HTTP interceptor:** on 401 it goes to `/login` and remembers where the user was heading; 403 shows a clear message rather than a "server error"; the `TWO_FACTOR_REQUIRED` code leads to `/settings/security` for 2FA setup.

| Route                                                           | What's there                                                                                                                                         | Access                                              |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `/login`                                                        | Passkey, password, 2FA                                                                                                                               | Everyone                                            |
| `/invite/:token`                                                | Create an account from an invitation; the link also verifies the email                                                                               | Via link                                            |
| `/` and `/photos/:id`                                           | Timeline and the viewer on top of it                                                                                                                 | Family members                                      |
| `/albums`, `/albums/:albumId` and `/albums/:albumId/photos/:id` | Albums, one album, and the viewer on top of it                                                                                                       | Family members (a private album: its author only)   |
| `/documents`, `/documents/:id`                                  | Documents with previews and metadata: filters by tag, person and a word of a title, tag or name; Upload sends files to the shared queue as documents | Family members (a private document: its owner only) |
| `/people`                                                       | The family's people named on documents: add, rename, delete (admins and owners)                                                                      | Family members                                      |
| `/tags`                                                         | The tags on documents the caller sees: rename, or merge into another tag after a confirmation                                                        | Family members                                      |
| `/search`                                                       | Search by metadata and OCR                                                                                                                           | Family members                                      |
| `/upload`                                                       | Upload queue                                                                                                                                         | member and above                                    |
| `/trash`                                                        | Trash                                                                                                                                                | member and above; emptying — admin                  |
| `/settings`                                                     | Tabs: Profile, Appearance, Security, Family (opens Profile)                                                                                          | Signed-in user                                      |
| `/settings/profile`                                             | Your name and birthday                                                                                                                               | Signed-in user                                      |
| `/settings/appearance`                                          | Interface language and size                                                                                                                          | Signed-in user                                      |
| `/settings/security`                                            | Passkeys, 2FA, active sessions                                                                                                                       | Signed-in user                                      |
| `/settings/family`                                              | The family's name, your role, members; invitations and member actions for admins and owners; Leave                                                   | Signed-in user                                      |
| `/family/members`                                               | Redirects to `/settings/family` (old links and emails)                                                                                               | —                                                   |
| `/favorites`                                                    | Personal favorites                                                                                                                                   | Family members                                      |

## Gallery and viewer

The gallery's main risk is performance with tens of thousands of photos, so only what's visible is rendered, and image URLs don't depend on presigned URL lifetimes.

- **Justified layout.** Rows are computed from aspect ratios (width and height come with every file; missing sizes count as square, ratios are capped at 4:1): each row fills the container width, the last keeps the row height of the tile size (`--tile-size-small`, `-medium` or `-large`). An album and the trash load pages of 200 as the end of the list comes near (`loadNearEnd` in web-ui); the end is watched anew whenever the items change, because on a wide screen a whole page of small tiles can leave it in view and the browser reports only changes.
- **The whole timeline at once (A11a).** `GET /timeline/summary` gives every month's counts and sum of proportions, so the page lays out the whole archive on one tall canvas (`timeline-layout.ts`, pure): real rows for loaded months, an estimated height for the rest. Only what is within one screen above and below the window is in the DOM, plus the row of the focused tile; months load when they come that near, those on the screen first, at most three at a time in pages of 500, and stay loaded. A month that fails says so in its place, with Try again. `TimelineView` turns the window's scroll into a canvas position: when heights above change, it moves the window in the same frame, so what is on the screen stays (the browser's own scroll anchoring is off meanwhile); at the very top it stays at the top, where new photos appear. A reload (after an upload or an Undo) re-reads the summary and marks loaded months stale; each keeps its tiles until its new reading is whole.
- **The scale (A11a).** With two months or more and over two screens of photos, `TimelineScale` shows years and months along the window's edge in place of the browser's scrollbar (`sk-own-scroll` on `html`). A year is as long as it has photos, but never shorter than its label. Press or drag to go there; a drag loads only what it rests on for 150 ms. In windows up to 37.5em it is a handle that fades 2 s after the last movement. For the keyboard and screen readers it is a slider over months: arrows by a month, Page Up and Page Down by a year, Home and End.
- **Width.** The timeline, the albums, an album and the trash use the whole window (`isWide(url)` in the shell); documents, people, tags, settings and upload keep a 48rem column. `scrollbar-gutter: stable` on `html` keeps the width the same with and without a scrollbar, so rows are not laid out again when the viewer opens.
- **Tile size.** Small, Medium (default) or Large, picked with the switch (`TileSizeSwitch`) in the heading of the timeline or an album; the trash follows it. `TileSizeService` (web-ui) keeps it in `localStorage`, so each device has its own; it does not depend on the interface size. The switch is hidden while there are no tiles and while selecting. The heading sticks under the shell's header (an album's scrolls away under 37.5em, where a long title makes it tall), so the size can be changed anywhere; the first photo under the heading stays where it was on the screen (`TimelineView` in the timeline, `holdPlace` from web-ui in an album).
- **Grouping by date.** Month headings use the counts from `GET /timeline/summary`, so they are right before a month loads; month names come from `Intl`.
- **Processing tiles.** A tile still processing shows "Processing…"; the store re-reads up to 20 of them every 5 s (`GET /assets/:id`). Until its metadata is read a new file sorts by its file or upload time, usually at the top; when the re-read brings the taken time, the tile moves to its place (or leaves until the month that holds it loads) and the month counts are re-read, and no tile is ever shown in two months. A finished upload reloads the timeline, at most once per 2 s. A tile without a preview (a failed file, a video before A4) shows a type icon, never a broken image.
- **Images:** `<img src="/api/v1/assets/:id/thumb">`. The API checks the cookie and responds with a 302 redirect to a short-lived presigned URL. HTML doesn't depend on URL expiry, and the browser caches previews. `loading="lazy"` and `srcset` from the 256 and 512 px previews (`size` parameter): high-density screens, and any row taller than 256 px, use 512.
- **The viewer** is a child route `/photos/:id` on top of the timeline: the link can be shared with a relative, Back works naturally, and the timeline position is preserved. As built in A4:
  - The timeline page holds the outlet; the viewer is a fixed dark overlay (`viewer-bg`, `on-viewer`) and its `ViewerStore` is provided on the route. Tiles are links carrying `fromTimeline` router state: closing (Esc, ✕) goes back in history then, else to `/`. The timeline then brings the asset shown last to the screen, loading its month first if need be, and focuses its tile; if the person scrolls meanwhile, it lets go. An album focuses the tile if it is loaded.
  - Neighbours come from the server (`GET /assets/:id/neighbors`), so a link opened cold pages correctly; the store prefetches the neighbours' previews and details. ← → (unless a field or a video has focus), the on-screen arrows (hidden at the ends) and a horizontal swipe over a quarter of the stage page; paging replaces the URL, so Back leaves the viewer. A step asked for while the next asset is still loading is kept and taken when it arrives.
  - Photos show `preview_1440` fitted to the screen; no zoom. Videos play the 720p rendition in `<video controls>` with the poster; while it is made the poster shows "Video is processing" and the details are asked again every 5 s; a failed rendition says to download the original.
  - "Information" (I) opens a panel: beside the media from 37.5em up, a bottom sheet below; open or closed is kept in `sessionStorage`. Rows only for known values: when taken (wall clock, with the offset when the file states one), camera and lens, dimensions · size · length, file name, who uploaded it ("Former member" when the account is gone) and when. "Download" is a plain link to `/api/v1/assets/:id/original`.
- **Selection and delete (A6a).** `PhotoTile` and `justify` live in `@swarm-keeper/web-ui`, shared by the gallery and the trash. Everyone who sees the tiles (`asset:read`, viewers too since A10a, to download) gets check rings: on hover or focus, and on every tile once something is selected. A long press (500 ms, cancelled by a move) or the ring starts a selection; while selecting, a click on a tile toggles it instead of opening the viewer, Esc clears it, and a selection bar takes the header's place with the count and, in its More menu, Delete (shown only when every selected item has `canDelete`). Delete asks first when two or more items are selected ("Move N items to the trash?", not a danger dialog, since the trash brings them back), then moves the selection to the trash in requests of 500, takes the tiles away, re-reads the month counts and offers Undo in the snack-bar for 8 s. The selection survives loading more pages.
- **Ranges and groups (A11b).** What is selected after a click, a range, a Shift+arrow stretch or a whole group follows from pure functions over ids (`picks.ts` in web-core), shared by the stores of the timeline, an album and the trash.
  - Shift+click adds everything between the photo selected last and the clicked one, and never takes anything out; without such a photo it selects only the clicked one. A ring (`GroupRing`, web-ui) before a month's name selects the month, or takes it out when all of it is selected; on a partly selected month it shows a dash. Under a mouse it shows on hover or focus, and on every month while selecting. Each day in the trash has the same ring, always shown. An album has Select all instead, in its menu and in the bar's More menu.
  - What is not loaded yet is read first ("gathering": the months between, three at a time; the album's or the day's remaining pages), and the selection changes once, when all of it is in. Until then the bar says "Adding the rest…" with Cancel in place of its actions (on a phone also in place of the count, so that the bar does not grow and move the photos). A failed read adds nothing and says so; another selecting action takes the place of the one under way, and leaving the page ends it. On the timeline a loaded month that may have changed since (after an upload) is read again too, so that a range never quietly lacks new photos.
- **Keyboard on tiles (A11b).** `TileKeys` (web-ui) makes the tiles of a page one tab stop. Tab enters on the tile that had the focus last if it is on the screen, else on the first one there; Shift+Tab goes to the ring of its month or day. Arrows move over the justified rows (Up and Down keep to the column they started in), Shift+arrows select on the way, Space toggles, and Enter opens the photo, also while selecting. At photos not loaded yet the focus waits: the timeline scrolls on by half a screen, an album and the trash read the next page.
  - The focus stays on its photo when the tiles are laid out anew, and goes to the next photo when its own is gone. `PhotoTile` draws the focus ring itself, over the photo. When the selection bar comes, changes or goes and takes the focused button along, `keepBarFocus` (web-ui) moves the keyboard to the bar's first button, or back to the photos.
  - Delete or Backspace moves the selection to the trash with the usual question (in the trash: deletes forever, with `archive:purge-trash`). Esc does one thing at a time: it closes what is open, else stops gathering, else clears the selection. Neither reaches the selection from a field, a menu, a dialog or the open photo (`pageKey`). Ctrl+click and Cmd+click are left to the browser.
- **Delete in the viewer (A6a).** A Delete button and the Delete key (when `canDelete`) move the shown asset to the trash, then show the next asset, else the previous, else close the viewer; the tile leaves the timeline beneath at once, and Undo restores the asset and reopens it.
- **Private and family (A6b).** Uploads are private until their owner shows them to the family. A private tile carries a lock (only its owner ever sees it). The selection bar's More menu (⋮) offers Show to family and/or Make private when the caller owns every selected item (`canChangeVisibility`) and some are private or family; the viewer has the matching button, and its information panel a "Visible to: only you / the whole family" row. When a run of uploads ends with new files, the end-of-run message's action is Show to family (instead of Show), and the upload page's finished summary has the same button; it shares the run's `done` assets, never the duplicates. Every change is followed by "N items are now visible to the family" or "…now private" with Undo, which reverts only what changed; there is no confirmation. The timeline store patches the items in place for changes made from the timeline or the viewer; a share from the upload message or page tells `UploadHub`, which reloads the timeline.
- **Albums (A7).** `/albums` lists the albums the caller sees, newest first, as cards (cover, title clamped to two lines, "N photos", a lock on private ones; the card width comes from the `album-card-min` tokens and a row always fits two); New album (`album:create`) asks for a title and Family / Only me, then opens the new album. `/albums/:albumId` has its own page and `AlbumStore` (provided on the route, like the trash's): a header with Back, the title, the count and a lock, and a menu with Rename, Make private / Show to family and Delete album per the album's `canEdit`, `canChangeVisibility` and `canDelete`; the album's photos oldest first in justified rows, 200 a page; the same selection as the timeline (long press and click handling live in `TilePress`, shared by both pages) with Remove from album (when every selected item has `canRemove`), Delete, and Show to family / Make private. Making a private album the family's asks first when it holds the caller's private photos (`SharePrivateDialog`: Show to family / Keep private); `ALBUM_HAS_OTHERS_PHOTOS` is explained in a snack-bar; deleting asks "Delete «title»? The photos stay in the archive." An unknown or unseen album shows a not-found state with a link to the albums.
- **Viewer in an album (A7).** The same `ViewerPage` is a child of the album route; it reads `albumId` from its parent route, so neighbours come from `GET /albums/:id/assets/:assetId/neighbors` (a 404 there is the missing state), paging and Undo stay under `/albums/:albumId/photos/…`, closing a cold link goes to the album, and deletes and visibility changes reach the `AlbumStore` beneath instead of the timeline. It adds Remove from album (`canRemove`) and Make cover (album `canEdit`, not already the cover). On screens under 37.5em the viewer's bar keeps Close, Info and Delete, and the other actions (Add to album, Remove from album, Make cover, Show to family / Make private, Download) move into a More menu. Every icon-only button in the viewer and on the album page has a tooltip with its name; the viewer's tooltips use its own colors (`sk-viewer-tooltip`), since it is dark in both themes.
- **Selection bar layout.** One labelled button for the page's main action (Add to album on the timeline, Remove from album in an album); every other action goes in the More menu (⋮), so the row never overflows in Russian or large mode. Delete is kept out of plain sight: last in that menu, after a divider. Under 37.5em the labelled button becomes an icon button with a tooltip.
- **Add to album (A7).** For `album:create`: in the timeline's selection bar and in the viewer. `AddToAlbum` (root service in the gallery) lists the albums with `canAdd`, or creates a new one in place (title, Family / Only me), then, for a family album holding some of the caller's own private photos, asks "N photos are visible only to you. Show them to the family?" with Show and add / Add, keep private (Cancel adds nothing). It adds in requests of 500, says "N photos added to «title»" with Open, and the photos shown to the family on the way flip in place on the page and in the viewer.
- **Trash (`/trash`, A6a).** Its own feature (`@swarm-keeper/feature-trash`), linked from the account menu for `asset:delete`. Tiles grouped by the day they were deleted, each with the whole days left before the nightly purge; a tap toggles the selection (tiles never open the viewer; the keyboard's place is their check rings). Restore for everyone on the page; Delete forever and Empty trash, after a danger confirmation naming the count, only with `archive:purge-trash`. An empty trash says what happens to deleted items and when.
- **Documents (A8a).** Its own feature (`@swarm-keeper/feature-documents`) with `/documents`, `/documents/:id` and `/people`; `DocumentsStore` is provided on the route. The list: a search over titles, tags and people (300 ms debounce), a person select and tag toggle buttons (a `?tag=` query param preselects one), and `DocumentCard`s, newest first. The document page reads with `httpResource`: the first-page preview (a note while it is made, or when it could not be), title, date (`Intl`, `dateStyle: 'long'`), tags (links to the list filtered by them), people, the file and who sees it; Download, Open (PDFs, in the browser's own viewer), Edit, Show to family / Make private, Move to photos and Delete, the last three with Undo. Edit is a Signal Form: title, a datepicker date (`LocaleDateAdapter` from web-ui; text it cannot read is an error, never a cleared date), `TagInput` and `PersonInput` (chips with autocomplete; Add "name" unless that exact name exists). The People page renames in place and deletes after a dialog (`asset:manage`); a name another person has, in any case, cannot be saved and is explained under the field, and Add "name" on a document picks that person if someone else has just added them. In the gallery, Make a document is in the selection bar's More menu and in the viewer (not in an album) for the caller's own photos; its snack-bar has Undo and Open (`ActionSnackBar` in web-ui). The trash lists documents. **A8a+:** a PDF dropped or picked anywhere (the timeline, `/upload`, the header's Upload) goes up as a document, while photos and videos in the same drop go to photos. The Tags page (`/tags`, linked next to People) renames a tag in place; a name another tag has, in any case, asks before merging into that tag's spelling. The header's Upload is the only upload button: while a documents page is shown (the list, a document, People, Tags; `UploadHub.uploadDocumentsHere`) it picks PDFs and images as documents; only the empty list keeps its own Upload, which does the same. **A8b:** the list's search field ("Search titles, tags, people and text") also searches inside documents' text, and the server orders the results (title, tag and person matches first, then by relevance); a card whose text matched shows a fragment with the words marked and the page, and a PDF's fragment opens the PDF at that page in a new tab. The document page tells whether its text was read: "Recognizing text…", "Text on N pages" (plus "first 100 of M pages read" past the cap), "Text found" for an image, "No text found", or "Could not recognize the text"; it does not poll, a reload shows the new state.
- **ZIP downloads (A10a).** Its own feature (`@swarm-keeper/feature-downloads`). Any page asks for a download through `DownloadHub` (web-core) with chosen ids or an album id; `DownloadIndicator`, mounted once in the shell, answers each request with the download dialog: the count and size from `POST /exports/estimate` ("Counting…" until then), Originals (default) or JPEG (for printing), and Download, which creates the export; a refusal (too much for one archive, three already being prepared, nothing to download) is said in the dialog, which stays open. `ExportQueue` (root) follows the exports started in this tab, asking `GET /exports/:id` every 2 s while one is waiting or being prepared, and starts the download of its ZIP once ready (`/exports/:id/file`). The selection bar of the timeline and of an album offers Download first, for viewers too (a viewer's bar has only Download), and keeps the selection; an album's menu offers Download album unless it is empty. Settings → Downloads (`/settings/downloads`) lists the caller's exports, newest first (`httpResource` on `GET /exports`, read again every 2 s while one is waiting or being prepared): the name, "120 items · JPEG" (and the size once ready), the state ("Waiting in line", "Preparing… 37 of 120", "Ready until Dec 28, 2026", "Could not be prepared", "Cancelled"), what was left out or kept as original, and Download (ready), Cancel (waiting or being prepared) or Delete (the rest). One snack-bar shows the oldest export still being prepared ("Waiting in line…", "Preparing the archive… 37 of 120", Cancel), then "Archive ready" with what was left out or kept as original, or "Could not prepare the archive", each with a link to Settings → Downloads, for 8 s. Another snack-bar (an Undo) takes the place; the note comes back only with a new export or state, not with progress. A reload forgets the queue (the Downloads page still lists every export); another account or family drops it.
- **Archive export (A10b).** Settings → Downloads starts with "Download everything of mine" and, with `archive:export`, "Download the family archive". `ArchiveDialog` says what is included and, from the estimate, how many files, how much and in how many parts; a refusal is said there, and after a network error its button tries again. Archive exports are listed as "My archive" and "Family archive", with a download for each part that is ready (`ExportParts`), also while the rest is being prepared; they never start downloading by themselves, the email says when they are ready. `/private-files/:familyId` (`PRIVATE_FILES_ROUTES`), where the email about leaving leads, is in the signed-in shell without a family guard: the family's name, what is there, until when, Prepare the archive, progress (read again every 2 s), the parts, and an empty page once nothing is left.

## Uploading from a computer

On the web, uploads cover manual scenarios: folders of old photos, document scans, large video archives. Phone auto-upload lives in the native app and uses the same API protocol.

1. **Picking files:** drag and drop, file picker or a whole folder (File System Access API where available, otherwise `webkitdirectory`). PDFs go up as documents. Other files are skipped and counted, with a reason that fits where they were dropped: "not photos, videos or PDFs", or in Documents "not PDFs or images". The end-of-run message counts them; a drop where nothing could go says so at once. When the run also has failures or photos that could be documents, that message offers both Show to family and Details. Other archives (rar, 7z, tar, gz, and a ZIP inside a ZIP) are not unpacked: the message where it was dropped (for one inside a ZIP, the end-of-run message) and the upload summary name the archive and say to unpack it and drop the folder.

   **A ZIP** is unpacked in the browser (`@zip.js/zip.js`, loaded with the first ZIP; the dev server does not prebundle it, or it would reload the page at that moment) and its files join the queue as separate files, by the same rules as a dropped folder; a ZIP with nothing to upload counts as one skipped file. Only its table of contents is read at first. Each file is taken out inside its upload slot, so at most two are out at once, and its checksum is compared; a stored one is a slice of the ZIP and takes no memory (its checksum is computed on the main thread, with pauses, so a big video doesn't freeze the tab). The file date is the ZIP's: its exact time, else its local time in the browser's zone, and none for January 1, 1980 or a time in the future. Folders and system leftovers (`__MACOSX`, `._*`, `.DS_Store`, `Thumbs.db`) are left out silently. A ZIP that cannot be opened (damaged, or with a password) is named in the end-of-run message and the summary; a damaged file inside one fails alone. While a ZIP is being read it counts as an active file, so leaving the page or switching the family asks first.
2. **Hashes:** SHA-256 is computed in a Web Worker as a stream (e.g. `hash-wasm`), so a 4 GB video doesn't freeze the tab.
3. **Dedup:** each file's hash goes to the server at upload init; a file that already exists among the user's own or the family's shared files is shown as a neutral duplicate and not uploaded. (The batch check comes with the native sync, A9.) The type comes from `File.type`, or from the extension when it is empty (HEIC, DNG, `.mts` in a folder, any file from a ZIP).
4. **Transfer:** multipart via presigned URLs, 3–4 parallel parts per file, 2–3 files at once, retries with exponential backoff.
5. **Completion:** `complete`, then the file stays in `processing` while workers build previews.

The queue lives in an app-level service, navigation doesn't interrupt it, and progress shows in the header; files dropped onto the timeline join it too. When a run ends, a message says what came of it (uploaded, already in the archive, failed) with Show to family when it uploaded new files (A6b), else a link to the timeline, or to the upload page when something failed; the header then shows a check mark for a few seconds, or an error mark until the upload page is opened, and the upload page's summary turns into the result. Leaving the page during an upload asks for confirmation. **Not yet:** resuming after the tab closes (queue state — file, hash, `uploadId`, finished parts — in IndexedDB, then picking the file again or confirming access through the File System Access API), and pausing. Today a closed tab loses unfinished uploads, and picking the files again starts them over.

## Contract with the native app

The web and native apps share no code, only the API. So everything that must behave the same is defined in the API, not in web code.

| What's shared         | How it's ensured                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Types and endpoints   | The OpenAPI spec is published from CI; the Angular and native clients are generated from it                                                                  |
| Version compatibility | `/api/v1`, additive changes only; `oasdiff` in CI catches breaking ones. Native apps update with a delay                                                     |
| UI permissions        | `GET /me` returns the role and permission list in the active family; both clients show buttons by it                                                         |
| Upload protocol       | SHA-256 → batch hash check → multipart via presigned URLs → `complete`; on iOS parts go to background `URLSession` tasks, on Android via WorkManager         |
| Sync                  | A "changes after cursor" endpoint with tombstones for deletions; needed by the native cache                                                                  |
| Authentication        | Web — cookie, native — bearer; for passkeys in the native app the domain serves `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` |

The native app's stack (Swift + Kotlin, Kotlin Multiplatform or Flutter) doesn't affect the web or the API and can be chosen later.

## Interface languages

The interface ships in two languages from day one: English and Russian. Language is a personal member setting, like the size mode: stored in the profile and switched without a reload.

- **Transloco, not Angular's built-in i18n.** The built-in one produces a separate build per language and switches only with a reload. Transloco uses one build, with translations as per-feature JSON files (`i18n/<feature>/en.json`, `ru.json`) loaded lazily with the feature. They are served at `/i18n/<scope>/<lang>.json` (root files at `/i18n/<lang>.json`, today in `apps/web/src/i18n`); a lazy route registers its scope with `provideTranslocoScope`. `provideWebCore()` sets up Transloco, and `AppearanceService` (`libs/web/core`) holds the language and size signals and reflects them on `<html lang>` and `data-size`.
- **Per-feature keys**, with English as the key and fallback language: `gallery.empty.title`, `upload.status.duplicate`. Templates contain no literal text. `pnpm lint` runs `pnpm i18n:check`: our parity script (`tools/i18n-check`) fails when `en.json` and `ru.json` of a folder differ in keys, and `transloco-keys-manager find -e` fails when code uses a key missing from the files. Keys built at runtime are listed in a `<!-- t(a.b, a.c) -->` comment so the keys manager sees them.
- **Plurals use ICU MessageFormat** (the messageformat plugin for Transloco). Russian has `one`, `few`, `many`; English has `one`, `other`.
- **Dates, numbers, file sizes, durations** go only through `Intl` with the user's locale: "12 июля 2025" / "July 12, 2025", "3,4 МБ" / "3.4 MB". `en` and `ru` locale data are registered; shared `fileSize` and `duration` pipes live in `libs/web/ui`. Material's `DateAdapter` switches locale together with the language.
- **Where the language comes from:** after sign-in — `locale` from `GET /me`; before sign-in (`/login`, `/invite/:token`) — `navigator.languages`, otherwise English; on the invitation page — the invitation's language. It's switched in "Settings → Appearance", next to the interface size. The `lang` attribute on `<html>` changes with the language.
- **API errors** arrive as codes with parameters (`upload.duplicate`, `invite.expired`); text comes from the `errors.<code>` key. Better Auth codes (`INVALID_EMAIL_OR_PASSWORD` etc.) and our auth codes (`INVITE_REQUIRED`, `TWO_FACTOR_REQUIRED`) are translated via `errors.auth.<code>` keys. Document tags are typed by people and never translated.
- **Not translated:** whatever people typed — album titles, captions, names, document titles and tags.
- **No fixed widths in layouts:** Russian strings are usually 20–30% longer than English. Playwright runs key screens in both languages.

A plural example in the translation files:

```json
// i18n/upload/en.json
{ "summary": "{count, plural, one {# file uploaded} other {# files uploaded}}" }

// i18n/upload/ru.json
{ "summary": "{count, plural, one {Загружен # файл} few {Загружено # файла} many {Загружено # файлов} other {Загружено # файла}}" }
```

The native app uses its own translation system and the shared glossary from the design system. Web translations are stored as JSON files in the repository; no separate translation service (Tolgee, Weblate) is needed.

## UI kit, accessibility, tests

- **Foundations page.** In development builds `/dev/foundations` shows the Material components, type scale, colors, plurals and formats, with switches for language, size and theme. The production build replaces `dev-routes.ts` with an empty list, so the page and its translations are not shipped.
- **UI kit — Angular Material (M3).** The fast path to a ready, accessible interface. For a family archive, predictability and accessibility matter more than a unique style. Angular Aria (stable in 22) is the alternative if we ever need a fully custom design.
- **Icons are SVG, not a font:** `provideIcons()` from `libs/web/ui` registers the icons listed in `libs/web/ui/icons.json` (`pnpm icons:build`), so only those ship (see `docs/design/README.md`). The app config imports it from `@swarm-keeper/web-ui/icons`, the icons' own entry: everything eager imports nothing else from web-ui, since the bundler keeps whatever the barrel references (Material's snack-bar and date code) in the first download once it is imported.
- **Accessibility from day one:** compact mode by default and large mode by each member's choice, contrast, keyboard navigation, labels on icons. People of all ages will use the interface.
- **Languages:** English and Russian from day one; see "Interface languages".
- **Unit tests — Vitest:** stores, the permission directive, the gallery layout, the upload queue.
- **End-to-end tests — Playwright** (`apps/web-e2e`, `pnpm e2e`): sign-in via invitation (passkey and password), password + TOTP sign-in, accepting a second family, an expired invitation, turning on 2FA, inviting / resending / cancelling with the email checked in Mailpit, adding / renaming / deleting passkeys (the last one stays), ending another session; later upload with dedup and resume, a viewer doesn't see the Upload button, another family is inaccessible. They run against the real API and the web dev server on their own ports and database, in both languages.
- **Auth screens** live in `libs/web/features/auth` (`/login`, `/invite/:token`, `/reset-password`, and a signed-in placeholder at `/` until the home exists); mockups in `docs/design/mockups/auth/`.
- **Signed-in shell** (`apps/web/src/app/shell`, loaded lazily): a header, sticky at the top of the page (its height goes to `--shell-bar-h`, under which the pages' own sticky bars and `scroll-padding` stop), with the sections Photos (`/`, also current on `/photos/…`) and Albums (`/albums/**`), marked with `aria-current`, and the user menu (Settings, Trash, Sign out) around every signed-in route; `authGuard` sits on the shell route. Under 50em the brand shows its mark only (the name stays for screen readers); under 37.5em the sections take a row of their own. The family switcher (`shell/family-switcher.ts`) stands next to the user menu. `AuthService.switchFamily` sets the active family and reloads `/me`; meanwhile the shell removes the page, then opens `/`, so no page of one family is shown in another, and a `BroadcastChannel` makes the browser's other tabs follow, since they share the session. Whatever outlives a page (stores provided on a route, the upload and export queues) registers `onAccountChange` from `web-core` to forget the previous family.
- **`/settings`**: four tabs, each its own route. The tab bar is a layout in the app (`apps/web/src/app/settings`), because the tabs come from two features: Profile, Appearance and Security from `libs/web/features/settings`, Family from `libs/web/features/family`.
  - **Profile:** your name (1–100 characters) and birthday, saved together through `PATCH /api/v1/me/profile`. The birthday uses Material's datepicker; a date typed by hand is read the way the interface language writes it (`31.12.1980`, `12/31/1980`) and sent as `YYYY-MM-DD` with no time-zone shift. Others see only its day and month.
  - **Appearance:** language (English / Русский) and interface size, applied at once and saved through `PATCH /api/v1/me/preferences`; a failed save puts the switch back and says so.
  - **Family** (`libs/web/features/family`): the family's name (owners and admins rename it through Edit, `PATCH /api/v1/family`, after which `/me` is reloaded), your role, the members from `GET /api/v1/family/members` with birthdays as day and month, and, for owners and admins only, pending invitations and the member actions described below; members and viewers see the list and nothing to change, and invitations are not even requested for them. Then Leave the family. Its danger confirmation (from `GET /api/v1/family/leave-preview`) says that access ends at once, that shared files stay, how many of your private files are erased on which date unless you are invited back (left out when there are none), and that an email follows. The last owner sees a note instead of the button. After leaving, `/me` is reloaded and the home page shows another family, or "You are not in any family. Ask a family member for an invitation."
- **`/settings/security`** (`libs/web/features/settings`): passkeys (add, rename, delete; a stale session is asked to sign in again; the last sign-in method is refused by the server), 2FA for people with a password (password → QR code and a code → backup codes shown once), and sessions through our own `/api/v1/me/sessions`.
- **Members on the Family tab** (`libs/web/features/family`): members with role badges, pending invitations with Resend and Cancel, the invite dialog (only an owner may grant Owner), and a 2FA note instead of the actions while 2FA is required. **Change role** (A6c) opens a dialog of the roles the caller may grant, the current one chosen; **Remove from family** asks first (access ends at once, shared files stay, private files are erased in 30 days unless the person is invited back, an email follows), with no Undo. Both call `/api/v1/family/members/...`; `LAST_OWNER`, `CANNOT_MANAGE_SELF` and `FORBIDDEN` have their own texts. Mockup: `docs/design/mockups/settings/members-security.html`.

## Open questions

- [ ] The native app's stack.

## Sources

- [What's new in Angular 22.0 (Ninja Squad)](https://blog.ninja-squad.com/2026/06/03/what-is-new-angular-22.0)
- [Angular v22: Signal Forms, resources, Angular Aria (InfoQ)](https://infoq.com/news/2026/08/angular-v22-released)
- [Angular's new yearly release cycle, v23 in June 2027 (angular.love)](https://angular.love/angular-new-release-cycle-release-schedule-change-explained)
- [Angular 22: OnPush by default, Resource API, Aria (JavaScript Conference)](https://javascript-conference.com/blog/angular-22-new-features-onpush-resource-api/)
