# ZIP Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A ZIP dropped or picked anywhere photos go uploads its photos, videos and PDFs as separate files, without unpacking it first.

**Architecture:** A lazily loaded reader turns a ZIP into a list of sources (name, size, date, `open()`). The upload queue holds sources instead of `File`s and opens each one inside its upload slot, so at most `FILE_CONCURRENCY` (2) files are out of the ZIP at once. A ZIP being read counts as one active file, so the header, the leave-page guard and the family switch work unchanged. Web only; the server does not change.

**Tech Stack:** Angular 22 signals, RxJS, `@zip.js/zip.js`, Transloco (ICU), Vitest (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-24-zip-upload-design.md`

## Global Constraints

- `@zip.js/zip.js` pinned to `2.27.0` in `apps/web/package.json` (beside `hash-wasm`) and in `libs/web/features/upload/package.json` (dev and peer, like `hash-wasm`). In app code only `zip.ts` imports it (tests also through `zip-testing.ts`), and `zip.ts` is reached only through a dynamic `import()`: the initial bundle must stay within its 500 kB budget.
- `configure({ useWebWorkers: false })`; the browser's own `DecompressionStream` does the work.
- `getData` does not verify checksums by default: always pass `{ checkSignature: true }`.
- Only `.zip` is unpacked. RAR, 7z, tar, gz and a ZIP inside a ZIP keep the "unpack it" text.
- Web: no literal text, tokens only, en and ru, checked at 1440 and 375.
- Run lint after tests and builds, never beside them (Sheriff trips over their temporary files).
- Commits: Conventional Commits, ending with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

- A ZIP made on a Mac or on Russian Windows, whose Cyrillic names carry no UTF-8 flag: names are readable, not `Ôþ`. → Task 1.
- An entry dated in the future (a local time from another zone): it uploads without a date; the server would refuse the date and fail the file. → Task 1.
- A broken ZIP dropped after a good run: that run's message is not shown again and its Show to family stays. → Task 2.
- A ZIP with nothing to upload (empty, or only system files): the person is told, not left with silence. → Task 2.
- A photo dropped together with a ZIP that finishes before the ZIP is read: one run, one message that counts both. → Task 2.

---

### Task 1: Reading a ZIP

**Files:**
- Create: `libs/web/features/upload/src/data-access/zip.ts`, `zip.spec.ts`, `zip-reader.ts`, `zip-testing.ts`
- Modify: `mime.ts`, `mime.spec.ts`, `upload-errors.ts` (same folder); `libs/web/core/src/files-from-drop.ts`, its spec, `libs/web/core/src/index.ts`; the two `package.json` files and `pnpm-lock.yaml`

**Interfaces — Produces:**

```ts
// zip-reader.ts (no zip.js import)
export interface UploadSource {
  name: string; // without folders
  size: number;
  modifiedAt: Date | null;
  open(): Promise<File>;
}
/** Rejects when the ZIP cannot be opened. */
export type ReadZip = (file: File) => Promise<UploadSource[]>;
export const ZIP_READER: InjectionToken<ReadZip>; // root; factory imports './zip' on first use
/** An entry that cannot be taken out of its ZIP. */
export class ZipEntryError extends Error {}

// zip.ts
export const readZip: ReadZip;

// zip-testing.ts: builds a ZIP with zip.js's ZipWriter
export interface TestEntry {
  name: string; data?: string; level?: 0 | 6; date?: Date;
  /** false: only the DOS local time is written. */
  exactDate?: boolean;
  password?: string;
}
export function makeZip(entries: TestEntry[], name?: string): Promise<File>;

// web-core
export function isZip(file: { name: string }): boolean; // /\.zip$/i; isArchive no longer matches zip
```

- `UploadErrorKey` gains `'unpack'`; `errorKey(new ZipEntryError())` is `'unpack'`.

- [ ] **Step 1: Add the dependency** at `2.27.0` in both packages, `pnpm install`.
- [ ] **Step 2: Failing tests** in `zip.spec.ts`:
  - `'lists stored and compressed files and gives back their bytes'`: `Альбом/a.jpg` (level 0) and `b.jpg` (level 6) → names `['a.jpg', 'b.jpg']`, right sizes, `await (await source.open()).text()` equals the data.
  - `'takes a name after a backslash too'`: `Album\\a.jpg` → `a.jpg`.
  - `'leaves out folders and system files'`: `dir/`, `__MACOSX/._a.jpg`, `._a.jpg`, `.DS_Store`, `Thumbs.db`, `a.jpg` → `['a.jpg']`.
  - `'reads Cyrillic names written without the UTF-8 flag'`: patch a ZIP's name bytes and clear flag `0x800` in the local (offset 6) and central (offset 8) headers; UTF-8 bytes and CP866 bytes `94 ae e2 ae` both read as `Фото`.
  - `'keeps the exact time, and reads a local one in this zone'`: an exact date `2020-05-06T07:08:09Z` comes back equal; with `exactDate: false`, `new Date(2019, 5, 1, 12, 0, 0)` comes back equal.
  - `'has no date for January 1, 1980, nor for one in the future'`: both `modifiedAt` are `null`.
  - `'fails only the damaged file'`: flip one data byte of a stored entry, and of a compressed one → `readZip` resolves, that `open()` rejects with `ZipEntryError`, the other opens.
  - `'refuses a damaged ZIP, a file that is not a ZIP, and a password'`: a truncated ZIP, `'not a zip'`, and an entry with a password → `readZip` rejects.
  - in `mime.spec.ts`, `'knows common types by extension when the type is empty'`: `jpg jpeg jfif png gif webp avif bmp tif tiff mp4 m4v mov avi webm mpg mpeg wmv` are image/* or video/*; `svg` and `txt` are null.
  - in the web-core spec: `isZip('A.ZIP')` true, `isArchive('a.zip')` false, `isArchive('a.rar')` true.
- [ ] **Step 3: Run** `pnpm --filter @swarm-keeper/web exec ng test --watch=false`. Expected: FAIL, no module `./zip`.
- [ ] **Step 4: Implement.** What the signatures leave open:
  - Names: pass `decodeText: (bytes, encoding)`: as `utf-8` when the encoding says so; else strict UTF-8 (`fatal: true`), and `ibm866` when that throws.
  - `open()` of a stored entry (`compressionMethod === 0`): run `getData(new WritableStream(), { checkSignature: true })`, which checks the bytes without keeping them and fills `entry.localDirectory.dataOffset`; then `new File([zip.slice(dataOffset, dataOffset + compressedSize)], name)`. Otherwise `getData(new BlobWriter(), { checkSignature: true })`.
  - `open()` rethrows a `DOMException` as it is (the ZIP itself can't be read: moved or deleted); any other error becomes `ZipEntryError`.
  - `modifiedAt` is `entry.lastModDate`, or `null` before January 2, 1980 local time or after now.
  - Any encrypted entry rejects the whole ZIP.
- [ ] **Step 5: Run** the tests again. Expected: PASS.
- [ ] **Step 6: Commit** `feat(web): read the files inside a ZIP`.

### Task 2: The queue takes ZIPs

**Files:**
- Modify: `libs/web/features/upload/src/data-access/upload-queue.ts`, `upload-queue.spec.ts`, `index.ts`; `libs/web/core/src/upload-hub.ts`, `upload-hub.spec.ts`; callers `libs/web/features/gallery/src/feature/timeline.page.ts` and its spec, `libs/web/features/documents/src/feature/documents.page.ts`, `libs/web/features/upload/src/feature/{upload.page,upload-button,upload-indicator}.ts` and the indicator's spec

**Interfaces:**
- Consumes: `UploadSource`, `ZIP_READER`, `isZip` (Task 1).
- Produces:
  - `UploadQueue.add(files, kind?): Promise<number>`: plain files are queued before it returns, a ZIP's files as soon as it is read; resolves with how many were queued once every ZIP is read.
  - `UploadHub.enqueue(files, options?): Promise<number>`; `UploadRequest.taken?: (count: Promise<number>) => void`. With no queue it resolves with `files.length`.
  - `UploadSummary.unopened: readonly string[]`; `total` and `active` include ZIPs being read, and so does `unsent`.
  - `UploadRunResult.id: number` (new for each run) and `UploadRunResult.unopened: readonly string[]`.
  - `skippedAlone` emits `{ count: number; place: SkipPlace; unopened: readonly string[] }`.

- [ ] **Step 1: Failing tests** in `upload-queue.spec.ts`, with a fake `ZIP_READER` whose promise and `open()` calls the test controls:
  - `'queues the files of a ZIP as separate files'`: `a.jpg`, `clip.mp4`, `scan.pdf`, `notes.txt` → items are the first three with kinds photo, video, document; `skipped` 1; `add` resolves 3; `init` gets `image/jpeg` and the source's `modifiedAt` as `fileModifiedAt`.
  - `'sends no date for a file without one'`: `modifiedAt: null` → `'fileModifiedAt' in body` is false.
  - `'in Documents, takes PDFs and images of a ZIP as documents'`: `a.jpg`, `clip.mp4` with `'document'` → one document, 1 skipped.
  - `'takes out at most two files at once'`: five files with `putPart` held → `open` called twice; releasing one lets the third open.
  - `'takes a failed file out of the ZIP again on retry'`: `open` rejects `ZipEntryError` once → step `failed`, error `unpack`, the other file is done; after `retry`, done, `open` called twice.
  - `'names a ZIP inside a ZIP as an archive to unpack'`: `inner.zip`, `a.jpg` → `archives` `['inner.zip']`, one item.
  - `'counts a ZIP being read as active'`: before the read resolves `active`, `total` and `unsent` are 1 and `lastRun()` is null; a `beforeunload` event is prevented.
  - `'names a ZIP it cannot open and uploads the rest'`: reader rejects, plus `b.jpg` → `summary().unopened` and `lastRun()!.unopened` are `['photos.zip']`, `done` 1.
  - `'a broken ZIP after a good run leaves that run as it was'`: same `lastRun()!.id` and `assetIds` as before; `skippedAlone` emitted `{ count: 0, place: 'media', unopened: ['photos.zip'] }`.
  - `'says so when a ZIP holds nothing to upload'`: reader resolves `[]` → `skippedAlone` emits count 1.
  - `'a photo done before the ZIP beside it is read is in the same run'`: `lastRun()` stays null until the ZIP's file is done, then `done` is 2.
  - `'drops a ZIP still being read when the family changes'`: change the family, then resolve the read → no items, `active` 0, `init` not called, `add` resolves 0.
  - Update `'names skipped archives apart…'` to `photos.rar`. In the hub spec, `enqueue` resolves 2, 1 and 0 as today's values.
  - in the indicator spec, `'does not announce a run again after a broken ZIP'`: after an announced run, `lastRun` goes null and back to the same `id` → the snack-bar opened once.
- [ ] **Step 2: Run** `pnpm --filter @swarm-keeper/web exec ng test --watch=false`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Decisions:
  - `Entry` holds a `source: UploadSource` instead of `file`. A plain `File` becomes a source whose `modifiedAt` is `new Date(file.lastModified)` and whose `open` returns it. `run` calls `open()` at its start, inside the slot, and keeps the file only in a local variable. `init` uses the opened file's size.
  - `reading` is a signal: ZIPs of an `add` leave it together, after that `add` has recorded its skipped and unopened, so a run cannot end in between.
  - A private flag "the next files start a new run" is set by `add` and `retry` when nothing is active, and cleared when files join; `joinBatch` uses it in place of `active === 0`.
  - A drop that queued nothing never touches the run: it emits `skippedAlone` when `count` or `unopened` is not empty. A ZIP that gives no files and skips none counts as one skipped file.
  - `reset` also clears `reading` and `unopened`, and bumps a generation number that an `add` compares after each read.
  - The indicator announces a run when its `id` differs from the last one it saw; the first value it reads counts as seen.
  - The timeline's `handOver` awaits `enqueue`; other callers use `void`.
- [ ] **Step 4: Run** the tests, then `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): upload the photos inside a ZIP`.

### Task 3: What the person sees

**Files:**
- Modify: `libs/web/features/upload/src/feature/upload.page.{html,ts,spec.ts}`, `upload-button.{ts,spec.ts}`, `upload-indicator.{ts,spec.ts}`; `libs/web/features/upload/src/ui/upload-item.ts` (key list); `libs/web/features/gallery/src/feature/timeline.page.{html,spec.ts}`; `libs/web/features/documents/src/feature/documents.page.html`; `apps/web/src/i18n/{en,ru}.json`, `apps/web/src/i18n/upload/{en,ru}.json`; `docs/architecture/frontend.md`

**Interfaces — Consumes:** `summary().unopened`, `lastRun().unopened`, `skippedAlone` with `unopened` (Task 2), error key `unpack` (Task 1).

Copy:

| Key | en | ru |
| --- | --- | --- |
| `upload.drop` | Drop photos, videos or a ZIP here | Перетащите сюда фото, видео или ZIP |
| `upload.error.unpack` | Couldn't take this file out of the ZIP | Не удалось достать файл из архива |
| `shell.uploadUnopened` | `{count, plural, =1 {Couldn't open {name}} other {Couldn't open # ZIP files}}` | `{count, plural, =1 {Не удалось открыть {name}} one {Не удалось открыть # архив} few {Не удалось открыть # архива} many {Не удалось открыть # архивов} other {Не удалось открыть # архива}}` |
| `upload.summary.unopened` | the same, starting in lower case | the same, starting in lower case |

- [ ] **Step 1: Failing tests:**
  - upload page: `'names a ZIP that could not be opened'` → the summary contains `couldn't open photos.zip` and shows the error icon, also when nothing else was dropped.
  - indicator: `'says which ZIP could not be opened'` → a run with `unopened: ['photos.zip']` and `done: 1` gives `1 file uploaded · Couldn't open photos.zip`, offers Details, and leaves the `upload-failed` mark; a `skippedAlone` with only `unopened` gives `Couldn't open photos.zip`, and with count 2 as well gives both parts.
  - button: `accept` is `image/*,video/*,application/pdf,.zip`, and on a documents page `application/pdf,image/*,.zip`.
  - timeline: the unpack message now for `photos.rar`; `'says how many files of a ZIP are uploading'` → a hub subscriber answering `Promise.resolve(3)` gives `Uploading 3 files`.
- [ ] **Step 2: Run** the web tests. Expected: FAIL.
- [ ] **Step 3: Implement** the texts, `.zip` in all four `accept`s (upload page, header button, timeline's empty state, Documents), and in the indicator treat `unopened` like failures for Details and the mark.
- [ ] **Step 4: Update** `docs/architecture/frontend.md`, "Uploading from a computer", item 1: ZIPs are unpacked in the browser (one paragraph: what is taken, dates, at most two files at once, what a broken ZIP does); the unpack text is for rar, 7z, tar, gz and nested ZIPs. Item 3: the type also comes from the extension for files from a ZIP.
- [ ] **Step 5: Run** the web tests, `pnpm typecheck`, `pnpm build`; then `pnpm lint`. Expected: PASS, the initial bundle within 500 kB, zip.js in a lazy chunk.
- [ ] **Step 6: Look at it** on the dev server at 1440 and 375, en and ru: the upload page empty, with a good ZIP, with a broken ZIP alone and beside photos, with a damaged entry; the header's message in each case. Fix what is off and look again.
- [ ] **Step 7: Commit** `feat(web): say what became of a ZIP`.

### Task 4: End to end, and a real Google Photos ZIP

**Files:**
- Create: `apps/web-e2e/tests/upload-zip.spec.ts`
- Modify: `apps/web-e2e/support/files.ts`, `apps/web-e2e/package.json` (`yazl` and `@types/yazl` `3.3.1`), `pnpm-lock.yaml`

**Interfaces — Produces:** `zipOf(entries: Record<string, Buffer>): Promise<Buffer>` in `support/files.ts` (one entry stored, the rest compressed).

- [ ] **Step 1: Write** `'a member drops a ZIP and finds its photos in the timeline'`: a new member; a ZIP of two `uniqueJpeg`s and `notes.txt`, dropped on the timeline as a `DataTransfer` built in the page → two `photo-tile`s become ready. Then the same ZIP through `files-input` on `/upload` → the finished summary has the texts of `upload.summary.duplicates` with count 2 and `upload.summary.skipped`, and nothing uploaded.
- [ ] **Step 2: Run** `pnpm e2e`. Expected: every scenario passes in `chromium-en` and `chromium-ru`.
- [ ] **Step 3: Read the owner's ZIP** (path from the owner; read only, never copied into the repo or sent anywhere): list the number of entries, their extensions, whether any `.json` is there, stored or compressed, the kind and values of the dates, and which photos have no capture time (exiftool). If those dates are the download day, tell the owner before merging: the fix is a decision about the design.
- [ ] **Step 4: Run** `pnpm test`, then `pnpm lint`. Expected: PASS.
- [ ] **Step 5: Commit** `test(web): a ZIP from drop to timeline`.
