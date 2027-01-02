import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { PartUrl, UploadInitStarted, UploadStatus } from '@swarm-keeper/api-client';
import { UploadHub, isArchive, isZip, onAccountChange } from '@swarm-keeper/web-core';
import {
  EMPTY,
  Subject,
  catchError,
  defer,
  from,
  lastValueFrom,
  map,
  mergeMap,
  retry,
  timer,
  toArray,
} from 'rxjs';
import { HASHER } from './hasher';
import { PDF_MIME, mimeFor } from './mime';
import { UPLOAD_API } from './upload-api';
import { type UploadErrorKey, errorKey, failureKey } from './upload-errors';
import { type UploadSource, ZIP_READER } from './zip-reader';

/** Files uploading at once. */
export const FILE_CONCURRENCY = 2;
/** Parts of one file uploading at once. */
export const PART_CONCURRENCY = 3;
/** Waits before each retry of a failed part. */
export const RETRY_DELAYS = [1000, 4000, 16000];
/** How often a completed upload's verification is checked, and for how long. */
export const POLL_MS = 2000;
export const POLL_LIMIT_MS = 10 * 60 * 1000;
/** How often a page is asked about after that: it still has to go into its document. */
const LONG_POLL_MS = 30_000;

export type UploadStep =
  'waiting' | 'hashing' | 'uploading' | 'verifying' | 'duplicate' | 'done' | 'failed';

export interface UploadItemState {
  id: string;
  name: string;
  size: number;
  kind: 'photo' | 'video' | 'document';
  step: UploadStep;
  /** 0..1 within the current step. */
  progress: number;
  error: UploadErrorKey | null;
  /** Done, but the server was still verifying when the status poll ran out. */
  stillProcessing: boolean;
  /**
   * The asset a `done` upload created or reached, or the photo a document upload found; null
   * otherwise, or when not known yet.
   */
  assetId: string | null;
  /** A document upload found the caller's own photo: it can be made a document instead. */
  convertible: boolean;
  /** It goes into a document, and is seen by whoever sees that: nothing is offered for it here. */
  page: boolean;
}

export interface UploadSummary {
  /** Files, and ZIPs being read (each counts as one until its files join). */
  total: number;
  done: number;
  duplicates: number;
  failed: number;
  /** Files dropped that were not photos, videos or PDFs (in Documents: PDFs or images), archives aside. */
  skipped: number;
  /** Names of dropped archives that are not unpacked: rar, 7z, tar, gz, a ZIP inside a ZIP. */
  archives: readonly string[];
  /** Names of ZIPs that could not be opened. */
  unopened: readonly string[];
  /** Waiting, hashing, uploading or verifying; and ZIPs being read. */
  active: number;
}

/** How a run of activity ended: its files only, counted once nothing is left to do. */
export interface UploadRunResult {
  /** Another run, another id. */
  id: number;
  total: number;
  done: number;
  duplicates: number;
  failed: number;
  /** The assets the run's `done` files created or reached: what "Show to family" shares. */
  assetIds: string[];
  /** They were shown to the family (and not undone). */
  shared: boolean;
  /** Every file went up as a document: the run is shown in Documents. */
  documents: boolean;
  /** Document uploads that found the caller's own photos, waiting for Make a document. */
  convertible: number;
  /** Files of the run's drops that could not go up (archives aside). */
  skipped: number;
  /** Where the latest of those drops was: the reason differs. `media` when none. */
  skippedPlace: SkipPlace;
  /** Names of ZIPs of the run's drops that could not be opened. */
  unopened: readonly string[];
  /** Names of archives inside those ZIPs: nobody but the queue saw them, and they stay packed. */
  archives: readonly string[];
}

/** A drop where nothing could go up (archives aside, unless found in a ZIP). */
export interface SkippedAlone {
  count: number;
  place: SkipPlace;
  /** Names of its ZIPs that could not be opened. */
  unopened: readonly string[];
  /** Names of archives inside its ZIPs. */
  archives: readonly string[];
}

/** Where skipped files were dropped: anywhere photos go, or Documents. */
export type SkipPlace = 'media' | 'documents';

/** The most ids one visibility request carries. */
const MAX_IDS = 500;

const ACTIVE: ReadonlySet<UploadStep> = new Set(['waiting', 'hashing', 'uploading', 'verifying']);

/** Share of a file's bytes that are through, for overall progress. */
function fraction(item: UploadItemState): number {
  if (item.step === 'waiting' || item.step === 'hashing') return 0;
  if (item.step === 'uploading') return item.progress;
  return 1;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Entry {
  source: UploadSource;
  mime: string;
  sha256: string | null;
  document: boolean;
  page: boolean;
  /** Hears of a page that is through only after its drop was told of. */
  late?: (assetId: string) => void;
}

/** What one `add` came to, over its plain files and its ZIPs. */
interface Drop {
  kind: 'document' | undefined;
  pages: boolean;
  /** The items queued. */
  queued: string[];
  skipped: number;
  unopened: string[];
  /** Archives inside its ZIPs. */
  archives: string[];
}

const asSource = (file: File): UploadSource => ({
  name: file.name,
  type: file.type,
  size: file.size,
  modifiedAt: new Date(file.lastModified),
  open: async () => file,
});

/**
 * The app-level upload queue: hash in a worker, ask the server, upload the parts straight to
 * storage, complete, and wait for verification. A ZIP's files join it as separate files, each
 * taken out when its turn comes. Lives in root, so navigation never stops it;
 * files are held in memory only (a closed tab ends the uploads).
 */
@Injectable({ providedIn: 'root' })
export class UploadQueue {
  private readonly api = inject(UPLOAD_API);
  private readonly hasher = inject(HASHER);
  private readonly hub = inject(UploadHub);
  private readonly readZip = inject(ZIP_READER);

  private readonly state = signal<readonly UploadItemState[]>([]);
  private readonly skipped = signal(0);
  private readonly archives = signal<readonly string[]>([]);
  private readonly unopened = signal<readonly string[]>([]);
  /** ZIPs being read: their files are about to join, so no run is over yet. */
  private readonly reading = signal(0);
  /** Skipped files of the current run, and where the latest were dropped. */
  private readonly runSkipped = signal<{ count: number; place: SkipPlace }>({
    count: 0,
    place: 'media',
  });
  /** ZIPs of the current run that could not be opened. */
  private readonly runUnopened = signal<readonly string[]>([]);
  /** Archives inside the current run's ZIPs. */
  private readonly runArchives = signal<readonly string[]>([]);
  private readonly skippedAlone$ = new Subject<SkippedAlone>();
  /** The last run was shown to the family. */
  private readonly shared = signal(false);
  /** Items of the current run of activity: overall progress counts only these. */
  private readonly batch = signal<ReadonlySet<string>>(new Set());
  /** Nothing was active: the next files to join start a new run. */
  private readonly startsRun = signal(true);
  private readonly runId = signal(0);
  /** Bumps on a reset: a ZIP still being read then belongs to nobody. */
  private session = 0;
  private readonly entries = new Map<string, Entry>();
  private readonly jobs = new Subject<string>();
  /** Who waits for what an item became. */
  private readonly waiting = new Map<string, (assetId: string | null) => void>();
  /** Hashing runs one file at a time, in one worker. */
  private hashing: Promise<unknown> = Promise.resolve();
  private nextId = 0;

  readonly items = this.state.asReadonly();
  /** A drop where nothing could go up (archives aside): no run starts, so it is told at once. */
  readonly skippedAlone = this.skippedAlone$.asObservable();

  readonly summary = computed<UploadSummary>(() => {
    const items = this.state();
    const count = (step: UploadStep) => items.filter((item) => item.step === step).length;
    const reading = this.reading();
    return {
      total: items.length + reading,
      done: count('done'),
      duplicates: count('duplicate'),
      failed: count('failed'),
      skipped: this.skipped(),
      archives: this.archives(),
      unopened: this.unopened(),
      active: items.filter((item) => ACTIVE.has(item.step)).length + reading,
    };
  });

  /** Files not wholly on the server yet: a reset loses them. One being verified is safe. */
  readonly unsent = computed(
    () =>
      this.state().filter((i) => ACTIVE.has(i.step) && i.step !== 'verifying').length +
      this.reading(),
  );

  /** The result of the latest run once it has finished; null while it runs or before any. */
  readonly lastRun = computed<UploadRunResult | null>(() => {
    const batch = this.batch();
    if (batch.size === 0 || this.summary().active > 0) return null;
    const items = this.state().filter((item) => batch.has(item.id));
    const count = (step: UploadStep) => items.filter((item) => item.step === step).length;
    return {
      id: this.runId(),
      total: items.length,
      done: count('done'),
      duplicates: count('duplicate'),
      failed: count('failed'),
      assetIds: items.flatMap((item) =>
        item.step === 'done' && item.assetId && !item.page ? [item.assetId] : [],
      ),
      shared: this.shared(),
      documents: items.every((item) => item.kind === 'document'),
      convertible: items.filter((item) => item.convertible).length,
      skipped: this.runSkipped().count,
      skippedPlace: this.runSkipped().place,
      unopened: this.runUnopened(),
      archives: this.runArchives(),
    };
  });

  /** Shows the last run's new assets to the family; returns the ids that changed. */
  async shareLastRun(): Promise<string[]> {
    const ids = this.lastRun()?.assetIds ?? [];
    // No run is over (a ZIP is being read): nothing is shown, so nothing is marked as shown.
    if (ids.length === 0) return [];
    const changed = await this.setVisibility(ids, 'family');
    this.shared.set(true);
    // The timeline reloads and drops the locks.
    this.hub.notifyChanged();
    return changed;
  }

  /** Undoes a share: makes `ids` private again, and takes them out of albums they were put in since. */
  async unshare(ids: readonly string[]): Promise<void> {
    await this.setVisibility(ids, 'private');
    this.shared.set(false);
    this.hub.notifyChanged();
  }

  private async setVisibility(
    ids: readonly string[],
    visibility: 'private' | 'family',
  ): Promise<string[]> {
    const changed: string[] = [];
    for (let i = 0; i < ids.length; i += MAX_IDS) {
      const part = ids.slice(i, i + MAX_IDS);
      const answer = await this.api.setVisibility(part, visibility, visibility === 'private');
      changed.push(...answer.changed);
    }
    return changed;
  }

  /** Bytes-weighted 0..1 over the current run while anything is active; null when idle. */
  readonly progress = computed<number | null>(() => {
    if (this.summary().active === 0) return null;
    // Only a ZIP being read: the batch is still the previous run's.
    if (this.startsRun()) return 0;
    const batch = this.batch();
    const items = this.state().filter((item) => batch.has(item.id));
    const total = items.reduce((sum, item) => sum + item.size, 0);
    if (total === 0) return 0;
    return items.reduce((sum, item) => sum + item.size * fraction(item), 0) / total;
  });

  constructor() {
    this.jobs
      .pipe(
        mergeMap((id) => defer(() => this.run(id)).pipe(catchError(() => EMPTY)), FILE_CONCURRENCY),
        takeUntilDestroyed(),
      )
      .subscribe();
    this.hub.requests
      .pipe(takeUntilDestroyed())
      .subscribe(({ files, kind, taken, assets, late }) => {
        const queued = this.join(files, kind, !!assets);
        taken?.(queued.then((ids) => ids.length));
        assets?.(queued.then((ids) => Promise.all(ids.map((id) => this.became(id, late)))));
      });
    // Files belong to the account and family that picked them: another session never uploads
    // them. Sign-out or a switch drops the queue; work in flight stops at its next step.
    onAccountChange(() => this.reset());
    // Leaving the page drops the files held in memory: ask first while anything is running.
    effect((onCleanup) => {
      if (this.summary().active === 0 || typeof window === 'undefined') return;
      const warn = (event: BeforeUnloadEvent) => event.preventDefault();
      window.addEventListener('beforeunload', warn);
      onCleanup(() => window.removeEventListener('beforeunload', warn));
    });
  }

  /**
   * Queues the photos, videos and PDFs (as documents) among `files`, or with `document` the PDFs
   * and images, as documents; anything else counts as skipped. Plain files are queued at once,
   * those inside a ZIP when it has been read. Answers how many were queued in all.
   */
  async add(files: readonly File[], kind?: 'document'): Promise<number> {
    return (await this.join(files, kind, false)).length;
  }

  /** Answers the items queued, in order. */
  private join(
    files: readonly File[],
    kind: 'document' | undefined,
    pages: boolean,
  ): Promise<string[]> {
    this.expectRun();
    const drop: Drop = { kind, pages, queued: [], skipped: 0, unopened: [], archives: [] };
    const zips = files.filter(isZip);
    this.take(drop, files.filter((file) => !isZip(file)).map(asSource));
    if (zips.length === 0) {
      this.settle(drop);
      return Promise.resolve(drop.queued);
    }
    const session = this.session;
    this.reading.update((n) => n + zips.length);
    return Promise.all(zips.map((zip) => this.unzip(drop, zip, session))).then(() => {
      if (session !== this.session) return [];
      // The run may end only once it knows what the drop skipped.
      this.settle(drop);
      this.reading.update((n) => n - zips.length);
      return drop.queued;
    });
  }

  private async unzip(drop: Drop, zip: File, session: number): Promise<void> {
    let sources: UploadSource[];
    try {
      sources = await this.readZip(zip);
    } catch {
      if (session !== this.session) return;
      drop.unopened.push(zip.name);
      this.unopened.update((names) => [...names, zip.name]);
      return;
    }
    if (session !== this.session) return;
    const before = drop.queued.length + drop.skipped;
    const archives = this.take(drop, sources);
    drop.archives.push(...archives);
    // Nothing in it at all: the ZIP itself is what was skipped.
    if (drop.queued.length + drop.skipped + archives.length === before) this.skip(drop, 1);
  }

  /** Queues what can go up among `sources`, counting the rest; answers the archives' names. */
  private take(drop: Drop, sources: readonly UploadSource[]): string[] {
    const added: UploadItemState[] = [];
    let skipped = 0;
    const archives: string[] = [];
    for (const source of sources) {
      const mime = mimeFor({ name: source.name, type: source.type ?? '' }, drop.kind);
      if (!mime) {
        if (isArchive(source) || isZip(source)) archives.push(source.name);
        else skipped++;
        continue;
      }
      const id = `u${++this.nextId}`;
      const document = drop.kind === 'document' || mime === PDF_MIME;
      this.entries.set(id, { source, mime, sha256: null, document, page: drop.pages });
      added.push({
        id,
        name: source.name,
        size: source.size,
        kind: document ? 'document' : mime.startsWith('video/') ? 'video' : 'photo',
        step: 'waiting',
        progress: 0,
        error: null,
        stillProcessing: false,
        assetId: null,
        convertible: false,
        page: drop.pages,
      });
    }
    this.skip(drop, skipped);
    if (archives.length > 0) this.archives.update((names) => [...names, ...archives]);
    if (added.length === 0) return archives;
    const ids = added.map((item) => item.id);
    drop.queued.push(...ids);
    this.joinBatch(ids);
    this.state.update((items) => [...items, ...added]);
    for (const item of added) this.jobs.next(item.id);
    return archives;
  }

  private skip(drop: Drop, count: number): void {
    drop.skipped += count;
    this.skipped.update((n) => n + count);
  }

  /** A drop is through: its run learns what was left out, or, with no run, the person at once. */
  private settle({ kind, queued, skipped, unopened, archives }: Drop): void {
    const place: SkipPlace = kind === 'document' ? 'documents' : 'media';
    if (queued.length === 0) {
      if (skipped + unopened.length + archives.length > 0) {
        this.skippedAlone$.next({ count: skipped, place, unopened, archives });
      }
      return;
    }
    if (skipped > 0) this.runSkipped.update((run) => ({ count: run.count + skipped, place }));
    if (unopened.length > 0) this.runUnopened.update((names) => [...names, ...unopened]);
    if (archives.length > 0) this.runArchives.update((names) => [...names, ...archives]);
  }

  /** Makes the photo a document upload found into a document. */
  async makeDocument(id: string): Promise<void> {
    const item = this.state().find((candidate) => candidate.id === id);
    if (!item?.convertible || !item.assetId) return;
    await this.api.setKind([item.assetId], 'document');
    this.patch(id, { convertible: false });
    this.hub.notifyChanged();
  }

  /** Starts a failed file again; a known hash is not computed twice. */
  retry(id: string): void {
    const item = this.state().find((candidate) => candidate.id === id);
    if (item?.step !== 'failed') return;
    this.expectRun();
    this.joinBatch([id]);
    this.patch(id, { step: 'waiting', progress: 0, error: null });
    this.jobs.next(id);
  }

  retryFailed(): void {
    for (const item of this.state()) {
      if (item.step === 'failed') this.retry(item.id);
    }
  }

  private reset(): void {
    this.session++;
    this.reading.set(0);
    this.unopened.set([]);
    this.runUnopened.set([]);
    this.runArchives.set([]);
    this.entries.clear();
    for (const id of [...this.waiting.keys()]) this.tell(id, null);
    this.state.set([]);
    this.skipped.set(0);
    this.archives.set([]);
    this.runSkipped.set({ count: 0, place: 'media' });
    this.shared.set(false);
    this.batch.set(new Set());
  }

  /** The file was dropped from the queue (sign-out): stop working on it. */
  private dropped(id: string): boolean {
    return !this.entries.has(id);
  }

  /** Called before files join: with nothing active, they will start a new run. */
  private expectRun(): void {
    if (this.summary().active === 0) this.startsRun.set(true);
  }

  private joinBatch(ids: string[]): void {
    const fresh = this.startsRun();
    if (fresh) {
      this.startsRun.set(false);
      this.runId.update((n) => n + 1);
      this.shared.set(false);
      this.runSkipped.set({ count: 0, place: 'media' });
      this.runUnopened.set([]);
      this.runArchives.set([]);
    }
    this.batch.update((batch) => new Set([...(fresh ? [] : batch), ...ids]));
  }

  /** What an item became, once it is through; null when it failed, was dropped, or is not known. */
  private became(id: string, late?: (assetId: string) => void): Promise<string | null> {
    const item = this.state().find((candidate) => candidate.id === id);
    if (item?.assetId) return Promise.resolve(item.assetId);
    const entry = this.entries.get(id);
    if (entry) entry.late = late;
    if (!item || !ACTIVE.has(item.step)) return Promise.resolve(null);
    return new Promise((resolve) => this.waiting.set(id, resolve));
  }

  private tell(id: string, assetId: string | null): void {
    const waiting = this.waiting.get(id);
    const entry = this.entries.get(id);
    if (waiting) waiting(assetId);
    else if (assetId) entry?.late?.(assetId);
    this.waiting.delete(id);
    if (assetId && entry) entry.late = undefined;
  }

  private patch(id: string, change: Partial<UploadItemState>): void {
    this.state.update((items) =>
      items.map((item) => (item.id === id ? { ...item, ...change } : item)),
    );
    if (change.step && !ACTIVE.has(change.step)) this.tell(id, change.assetId ?? null);
  }

  private hash(file: File, onProgress: (read: number) => void): Promise<string> {
    const run = this.hashing.then(() => this.hasher.hash(file, onProgress));
    this.hashing = run.catch(() => undefined);
    return run;
  }

  /**
   * Hashes, asks the server, uploads and completes one file. Verification is polled outside
   * the upload slot, so a file the server is still checking never holds up the next one.
   */
  private async run(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) return;
    try {
      if (!entry.sha256) this.patch(id, { step: 'hashing', progress: 0 });
      // Out of its ZIP only while this runs: nothing else keeps the file.
      const file = await entry.source.open();
      if (this.dropped(id)) return;
      if (!entry.sha256) {
        entry.sha256 = await this.hash(file, (read) =>
          this.patch(id, { progress: file.size ? read / file.size : 1 }),
        );
      }
      if (this.dropped(id)) return;
      this.patch(id, { step: 'uploading', progress: 0 });
      const { modifiedAt } = entry.source;
      const init = await this.api.init({
        size: file.size,
        mime: entry.mime,
        sha256: entry.sha256,
        originalName: entry.source.name,
        ...(modifiedAt && { fileModifiedAt: modifiedAt.toISOString() }),
        ...(entry.document && { kind: 'document' as const }),
      });
      if (this.dropped(id)) return;
      if (init.status === 'exists') {
        const convertible = entry.document && !entry.page && init.kind === 'photo';
        this.patch(id, {
          step: 'duplicate',
          progress: 1,
          ...(entry.document && { assetId: init.assetId, convertible }),
        });
        this.hub.notifyChanged();
        return;
      }
      const parts = await this.uploadParts(id, file, init);
      if (this.dropped(id)) return;
      this.patch(id, { step: 'verifying', progress: 1 });
      const status = await this.api.complete(init.uploadId, parts);
      void this.verify(id, init.uploadId, status);
    } catch (error) {
      this.patch(id, { step: 'failed', error: errorKey(error) });
    }
  }

  /**
   * Polls a completed upload until the server has verified it, or the limit runs out. A page is
   * asked about after that too, now and then: its document waits for it.
   */
  private async verify(id: string, uploadId: string, first: UploadStatus): Promise<void> {
    try {
      let status = first;
      const deadline = Date.now() + POLL_LIMIT_MS;
      let late = false;
      while (status.status === 'pending' || status.status === 'verifying') {
        if (!late && Date.now() >= deadline) {
          this.patch(id, { step: 'done', stillProcessing: true });
          this.hub.notifyChanged();
          if (!this.entries.get(id)?.page) return;
          late = true;
        }
        await sleep(late ? LONG_POLL_MS : POLL_MS);
        if (this.dropped(id)) return;
        status = await this.api.status(uploadId);
      }
      if (this.dropped(id)) return;
      if (status.status === 'failed') {
        this.patch(id, {
          step: 'failed',
          error: failureKey(status.errorCode),
          stillProcessing: false,
        });
        return;
      }
      this.patch(id, { step: 'done', assetId: status.assetId ?? null, stillProcessing: false });
      this.hub.notifyChanged();
    } catch (error) {
      this.patch(id, { step: 'failed', error: errorKey(error), stillProcessing: false });
    }
  }

  /** Uploads every part, a few at a time, each retried with backoff; returns their ETags. */
  private uploadParts(
    id: string,
    file: File,
    init: UploadInitStarted,
  ): Promise<{ partNumber: number; etag: string }[]> {
    const sent = new Map<number, number>();
    const report = () => {
      const total = [...sent.values()].reduce((sum, n) => sum + n, 0);
      this.patch(id, { progress: file.size ? Math.min(1, total / file.size) : 1 });
    };
    return lastValueFrom(
      from(init.parts).pipe(
        mergeMap((part) => {
          const start = (part.partNumber - 1) * init.partSize;
          const body = file.slice(start, start + init.partSize);
          const target = { ...part, refreshed: false };
          return defer(() =>
            this.putPart(init.uploadId, target, body, (n) => {
              sent.set(part.partNumber, n);
              report();
            }),
          ).pipe(
            retry({ count: RETRY_DELAYS.length, delay: (_e, n) => timer(RETRY_DELAYS[n - 1]!) }),
            map((etag) => ({ partNumber: part.partNumber, etag })),
          );
        }, PART_CONCURRENCY),
        toArray(),
        map((parts) => parts.sort((a, b) => a.partNumber - b.partNumber)),
      ),
    );
  }

  /**
   * One PUT; a rejected presigned URL gets fresh URLs once. An expired URL is 403 on AWS and
   * 400 ("Date is too old") on Garage.
   */
  private async putPart(
    uploadId: string,
    part: PartUrl & { refreshed: boolean },
    body: Blob,
    onProgress: (sent: number) => void,
  ): Promise<string> {
    try {
      return await this.api.putPart(part.url, body, onProgress);
    } catch (error) {
      if (
        !(error instanceof HttpErrorResponse) ||
        (error.status !== 403 && error.status !== 400) ||
        part.refreshed
      ) {
        throw error;
      }
      part.refreshed = true;
      const [fresh] = await this.api.parts(uploadId, [part.partNumber]);
      part.url = fresh!.url;
      return this.api.putPart(part.url, body, onProgress);
    }
  }
}
