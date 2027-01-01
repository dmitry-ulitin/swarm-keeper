import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  PartUrl,
  UploadInitRequest,
  UploadInitResult,
  UploadStatus,
} from '@swarm-keeper/api-client';
import { AuthService, UploadHub } from '@swarm-keeper/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HASHER, type Hasher } from './hasher';
import { UPLOAD_API, type UploadApi } from './upload-api';
import { UploadQueue } from './upload-queue';
import { type ReadZip, type UploadSource, ZIP_READER, ZipEntryError } from './zip-reader';

const SHA = 'a'.repeat(64);
const PART = 4;

/** A file of `size` bytes; the type the browser would report. */
const file = (name: string, size = 10, type = 'image/jpeg') =>
  new File([new Uint8Array(size)], name, { type, lastModified: Date.UTC(2021, 5, 1) });

const zip = (name = 'photos.zip') => new File(['x'], name, { type: 'application/zip' });

/** A file inside a ZIP; `open` can be made to fail or to wait. */
const source = (
  name: string,
  open: () => Promise<File> = async () => new File(['12345'], name),
  modifiedAt: Date | null = new Date('2020-05-06T07:08:09Z'),
) => ({ name, size: 5, modifiedAt, open: vi.fn(open) });

const httpError = (status: number, code?: string) =>
  new HttpErrorResponse({ status, error: code ? { code, params: {} } : null });

const urls = (n: number, prefix = 'put') =>
  Array.from({ length: n }, (_, i) => ({ partNumber: i + 1, url: `${prefix}/${i + 1}` }));

class FakeApi implements UploadApi {
  inFlight = new Map<string, number>();
  maxInFlight = 0;
  init = vi.fn(async (body: UploadInitRequest): Promise<UploadInitResult> => ({
    status: 'upload',
    uploadId: `u-${body.originalName}`,
    partSize: PART,
    parts: urls(Math.ceil(body.size / PART)),
  }));
  parts = vi.fn(async (_id: string, numbers: number[]): Promise<PartUrl[]> =>
    numbers.map((n) => ({ partNumber: n, url: `fresh/${n}` })),
  );
  complete = vi.fn(async (): Promise<UploadStatus> => ({ status: 'verifying' }));
  status = vi.fn(async (): Promise<UploadStatus> => ({ status: 'done', assetId: 'x' }));
  setKind = vi.fn<(ids: string[], kind: 'document' | 'photo') => Promise<{ changed: string[] }>>(
    async (ids) => ({ changed: ids }),
  );
  setVisibility = vi.fn<
    (
      ids: string[],
      visibility: 'private' | 'family',
      leaveAlbums?: boolean,
    ) => Promise<{ changed: string[] }>
  >(async (ids) => ({ changed: ids }));
  putPart = vi.fn(async (url: string, body: Blob, onProgress: (sent: number) => void) => {
    onProgress(body.size);
    return `etag-${url}`;
  });
}

const hasher = (): Hasher & { hash: ReturnType<typeof vi.fn> } => ({
  hash: vi.fn(async (f: File, onProgress: (read: number) => void) => {
    onProgress(f.size);
    return SHA;
  }),
});

/** Lets every pending promise chain and due timer run. */
async function settle() {
  for (let i = 0; i < 30; i++) await vi.advanceTimersByTimeAsync(0);
}

/** Settles, then lets the first status poll (2 s after complete) run. */
async function finish() {
  await settle();
  await vi.advanceTimersByTimeAsync(2000);
  await settle();
}

describe('UploadQueue', () => {
  let api: FakeApi;
  let hash: ReturnType<typeof hasher>;
  let readZip: ReturnType<typeof vi.fn<ReadZip>>;
  const user = signal<{ id: string } | null>({ id: 'user-a' });
  const family = signal<{ id: string } | null>({ id: 'family-1' });

  function setup() {
    user.set({ id: 'user-a' });
    family.set({ id: 'family-1' });
    TestBed.configureTestingModule({
      providers: [
        { provide: UPLOAD_API, useValue: api },
        { provide: HASHER, useValue: hash },
        { provide: ZIP_READER, useValue: (f: File) => readZip(f) },
        { provide: AuthService, useValue: { user, activeFamily: family } },
      ],
    });
    return { queue: TestBed.inject(UploadQueue), hub: TestBed.inject(UploadHub) };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.resetTestingModule();
    api = new FakeApi();
    hash = hasher();
    readZip = vi.fn<ReadZip>(async () => []);
  });
  afterEach(() => vi.useRealTimers());

  it('uploads files handed over as documents with that kind', async () => {
    const { queue, hub } = setup();
    hub.enqueue([file('scan.pdf', 10, 'application/pdf'), file('a.mp4', 10, 'video/mp4')], {
      kind: 'document',
    });
    await finish();
    expect(api.init).toHaveBeenCalledTimes(1);
    expect(api.init.mock.calls[0]![0]).toMatchObject({ mime: 'application/pdf', kind: 'document' });
    expect(queue.items()[0]).toMatchObject({ kind: 'document', step: 'done' });
    expect(queue.summary().skipped).toBe(1);
  });

  it('tells the ids of what it uploaded, in order', async () => {
    const { queue, hub } = setup();
    api.init.mockImplementation(async (body) => {
      if (body.originalName === 'there.jpg') {
        return { status: 'exists', assetId: 'old', kind: 'photo' } as UploadInitResult;
      }
      if (body.originalName === 'bad.jpg') throw httpError(400, 'INVALID_REQUEST');
      return { status: 'upload', uploadId: 'u', partSize: PART, parts: urls(3) };
    });
    const names = ['new.jpg', 'there.jpg', 'notes.txt', 'bad.jpg'];
    const ids = hub.uploadPages(
      names.map((n) => file(n, 10, n.endsWith('txt') ? 'text/plain' : undefined)),
    );
    await finish();
    // One for each file taken: the text file was not.
    expect(await ids).toEqual(['x', 'old', null]);
    // They go into a document: neither shown to the family by themselves, nor made documents.
    expect(queue.lastRun()).toMatchObject({ done: 1, assetIds: [], convertible: 0 });
  });

  it('tells of a page that goes through once it is tried again', async () => {
    const { queue, hub } = setup();
    const late = vi.fn();
    api.init.mockRejectedValueOnce(httpError(500, 'INTERNAL'));
    const ids = hub.uploadPages([file('a.jpg'), file('b.jpg')], late);
    await finish();
    expect(await ids).toEqual([null, 'x']);
    expect(late).not.toHaveBeenCalled();
    api.init.mockRejectedValueOnce(httpError(500, 'INTERNAL'));
    queue.retryFailed();
    await finish();
    expect(late).not.toHaveBeenCalled();
    queue.retryFailed();
    await finish();
    expect(late).toHaveBeenCalledExactlyOnceWith('x');
  });

  it('tells of a page whose check takes longer than one waits', async () => {
    api.status.mockResolvedValue({ status: 'verifying' });
    const { queue, hub } = setup();
    const late = vi.fn();
    const ids = hub.uploadPages([file('a.jpg', 3)], late);
    await settle();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    await settle();
    expect(await ids).toEqual([null]);
    expect(queue.items()[0]).toMatchObject({ step: 'done', stillProcessing: true });
    api.status.mockResolvedValue({ status: 'done', assetId: 'x' });
    await vi.advanceTimersByTimeAsync(60 * 1000);
    await settle();
    expect(late).toHaveBeenCalledExactlyOnceWith('x');
    expect(queue.items()[0]).toMatchObject({ stillProcessing: false, assetId: 'x' });
  });

  it('knows nothing of pages still uploading when the account changes', async () => {
    const { hub } = setup();
    TestBed.tick();
    api.init.mockImplementation(() => new Promise(() => undefined));
    const ids = hub.uploadPages([file('a.jpg')]);
    await settle();
    family.set({ id: 'family-2' });
    TestBed.tick();
    expect(await ids).toEqual([null]);
  });

  it('queues a PDF dropped without a kind as a document', async () => {
    const { queue } = setup();
    queue.add([file('a.jpg'), file('scan.pdf', 10, 'application/pdf')]);
    await finish();
    expect(queue.items().map((i) => i.kind)).toEqual(['photo', 'document']);
    const pdf = api.init.mock.calls.find(([body]) => body.originalName === 'scan.pdf')!;
    expect(pdf[0]).toMatchObject({ mime: 'application/pdf', kind: 'document' });
  });

  it('counts skipped files in the run with their place', async () => {
    const { queue } = setup();
    queue.add([file('a.jpg'), file('notes.docx', 3, '')]);
    await finish();
    expect(queue.lastRun()).toMatchObject({ skipped: 1, skippedPlace: 'media' });
    queue.add([file('b.jpg'), file('clip.mp4', 3, 'video/mp4')], 'document');
    await finish();
    expect(queue.lastRun()).toMatchObject({ skipped: 1, skippedPlace: 'documents' });
  });

  it('a drop with nothing to upload says so at once', async () => {
    const { queue } = setup();
    const seen: unknown[] = [];
    queue.skippedAlone.subscribe((skip) => seen.push(skip));
    queue.add([file('notes.docx', 3, ''), file('a.txt', 3, 'text/plain')]);
    expect(seen).toEqual([{ count: 2, place: 'media', unopened: [], archives: [] }]);
    expect(queue.lastRun()).toBeNull();
    queue.add([file('photos.rar', 3, '')]);
    expect(seen).toHaveLength(1);
  });

  it('a new run starts its skipped count from zero', async () => {
    const { queue } = setup();
    queue.add([file('a.jpg'), file('x.txt', 3, 'text/plain')]);
    await finish();
    expect(queue.lastRun()?.skipped).toBe(1);
    queue.add([file('b.jpg')]);
    await finish();
    expect(queue.lastRun()?.skipped).toBe(0);
  });

  it('sends no kind for photos', async () => {
    const { hub } = setup();
    hub.enqueue([file('a.jpg')]);
    await finish();
    expect(api.init.mock.calls[0]![0]).not.toHaveProperty('kind');
  });

  it('offers to make the caller’s own photo a document when a document upload finds it', async () => {
    const { queue, hub } = setup();
    api.init.mockResolvedValueOnce({ status: 'exists', assetId: 'p1', kind: 'photo' });
    hub.enqueue([file('scan.jpg')], { kind: 'document' });
    await finish();
    expect(queue.items()[0]).toMatchObject({
      step: 'duplicate',
      assetId: 'p1',
      convertible: true,
    });
    expect(queue.lastRun()).toMatchObject({ documents: true, convertible: 1 });
    const before = TestBed.inject(UploadHub).changed();
    await queue.makeDocument(queue.items()[0]!.id);
    expect(api.setKind).toHaveBeenCalledWith(['p1'], 'document');
    expect(queue.items()[0]).toMatchObject({ convertible: false });
    expect(TestBed.inject(UploadHub).changed()).toBe(before + 1);
  });

  it('marks a file the server already has as duplicate and notifies the hub', async () => {
    api.init.mockResolvedValueOnce({ status: 'exists', assetId: 'a1', kind: 'photo' as const });
    const { queue, hub } = setup();
    const before = hub.changed();
    queue.add([file('a.jpg')]);
    await settle();
    expect(queue.items()[0]).toMatchObject({
      name: 'a.jpg',
      step: 'duplicate',
      error: null,
      assetId: null,
    });
    expect(api.putPart).not.toHaveBeenCalled();
    expect(hub.changed()).toBe(before + 1);
    expect(queue.summary()).toMatchObject({ total: 1, duplicates: 1, active: 0 });
  });

  it('uploads parts, completes with their ETags and ends done after the status poll', async () => {
    api.status.mockResolvedValueOnce({ status: 'verifying' });
    const { queue, hub } = setup();
    const before = hub.changed();
    queue.add([file('a.jpg', 10)]);
    await settle();
    expect(api.init).toHaveBeenCalledWith({
      size: 10,
      mime: 'image/jpeg',
      sha256: SHA,
      originalName: 'a.jpg',
      fileModifiedAt: '2021-06-01T00:00:00.000Z',
    });
    expect(api.putPart.mock.calls.map((c) => [c[0], (c[1] as Blob).size])).toEqual([
      ['put/1', 4],
      ['put/2', 4],
      ['put/3', 2],
    ]);
    expect(api.complete).toHaveBeenCalledWith('u-a.jpg', [
      { partNumber: 1, etag: 'etag-put/1' },
      { partNumber: 2, etag: 'etag-put/2' },
      { partNumber: 3, etag: 'etag-put/3' },
    ]);
    expect(queue.items()[0]!.step).toBe('verifying');
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(queue.items()[0]!.step).toBe('verifying');
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(queue.items()[0]).toMatchObject({ step: 'done', stillProcessing: false });
    expect(hub.changed()).toBe(before + 1);
  });

  it('runs at most 2 files and 3 parts per file at once', async () => {
    const open = new Map<string, number>();
    let max = 0;
    let perFileMax = 0;
    api.putPart.mockImplementation(
      (url: string) =>
        new Promise<string>(() => {
          const id = url.split('/')[0]!;
          open.set(id, (open.get(id) ?? 0) + 1);
          max = Math.max(
            max,
            [...open.values()].reduce((a, b) => a + b, 0),
          );
          perFileMax = Math.max(perFileMax, ...open.values());
        }),
    );
    api.init.mockImplementation(async (body) => ({
      status: 'upload',
      uploadId: body.originalName,
      partSize: PART,
      parts: urls(5, body.originalName),
    }));
    const { queue } = setup();
    queue.add([file('a.jpg', 20), file('b.jpg', 20), file('c.jpg', 20), file('d.jpg', 20)]);
    await settle();
    expect(open.size).toBe(2);
    expect(perFileMax).toBe(3);
    expect(max).toBe(6);
    expect(queue.items().map((i) => i.step)).toEqual([
      'uploading',
      'uploading',
      'waiting',
      'waiting',
    ]);
  });

  it('retries a failed part after 1 s, 4 s and 16 s, then fails the file as network', async () => {
    api.putPart.mockRejectedValue(httpError(0));
    const { queue } = setup();
    queue.add([file('a.jpg', 3)]);
    await settle();
    expect(api.putPart).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(api.putPart).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(api.putPart).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4000);
    await settle();
    expect(api.putPart).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(16000);
    await settle();
    expect(api.putPart).toHaveBeenCalledTimes(4);
    expect(queue.items()[0]).toMatchObject({ step: 'failed', error: 'network' });
    expect(queue.summary()).toMatchObject({ failed: 1, active: 0 });
  });

  it('refreshes part URLs once on 403 and continues', async () => {
    api.putPart.mockRejectedValueOnce(httpError(403));
    const { queue } = setup();
    queue.add([file('a.jpg', 3)]);
    await settle();
    expect(api.parts).toHaveBeenCalledWith('u-a.jpg', [1]);
    expect(api.putPart.mock.calls.map((c) => c[0])).toEqual(['put/1', 'fresh/1']);
    expect(api.complete).toHaveBeenCalledWith('u-a.jpg', [{ partNumber: 1, etag: 'etag-fresh/1' }]);
  });

  it('maps 415 to unsupported, 413 to tooLarge, HASH_MISMATCH/UPLOAD_INCOMPLETE to damaged', async () => {
    api.init
      .mockRejectedValueOnce(httpError(415, 'UNSUPPORTED_MEDIA_TYPE'))
      .mockRejectedValueOnce(httpError(413, 'FILE_TOO_LARGE'));
    api.status.mockResolvedValueOnce({ status: 'failed', errorCode: 'HASH_MISMATCH' });
    api.complete
      .mockResolvedValueOnce({ status: 'verifying' })
      .mockRejectedValueOnce(httpError(409, 'UPLOAD_INCOMPLETE'));
    const { queue } = setup();
    queue.add([file('a.jpg'), file('b.jpg')]);
    await settle();
    queue.add([file('c.jpg'), file('d.jpg')]);
    await settle();
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    api.init.mockRejectedValueOnce(httpError(500, 'INTERNAL'));
    queue.add([file('e.jpg')]);
    await settle();
    expect(queue.items().map((i) => [i.name, i.error])).toEqual([
      ['a.jpg', 'unsupported'],
      ['b.jpg', 'tooLarge'],
      ['c.jpg', 'damaged'],
      ['d.jpg', 'damaged'],
      ['e.jpg', 'unknown'],
    ]);
  });

  it('counts files with no photo or video type as skipped without calling the API', async () => {
    const { queue } = setup();
    queue.add([file('notes.txt', 3, 'text/plain'), file('IMG.HEIC', 3, '')]);
    await settle();
    expect(queue.summary().skipped).toBe(1);
    expect(queue.items().map((i) => i.name)).toEqual(['IMG.HEIC']);
    expect(api.init).toHaveBeenCalledTimes(1);
    expect(api.init.mock.calls[0]![0].mime).toBe('image/heic');
  });

  it('names skipped archives apart from other skipped files', async () => {
    const { queue } = setup();
    queue.add([file('photos.rar', 3, ''), file('notes.txt', 3, 'text/plain'), file('a.jpg', 3)]);
    await settle();
    expect(queue.summary().skipped).toBe(1);
    expect(queue.summary().archives).toEqual(['photos.rar']);
    expect(queue.items().map((i) => i.name)).toEqual(['a.jpg']);
  });

  describe('a ZIP', () => {
    /** A read the test finishes itself. */
    function heldRead() {
      let resolve!: (sources: UploadSource[]) => void;
      readZip.mockImplementationOnce(() => new Promise((ok) => (resolve = ok)));
      return (sources: UploadSource[]) => resolve(sources);
    }

    it('queues its files as separate files', async () => {
      readZip.mockResolvedValue(
        ['a.jpg', 'clip.mp4', 'scan.pdf', 'notes.txt'].map((n) => source(n)),
      );
      const { queue } = setup();
      expect(await queue.add([zip()])).toBe(3);
      await finish();
      expect(queue.items().map(({ name, kind, step }) => [name, kind, step])).toEqual([
        ['a.jpg', 'photo', 'done'],
        ['clip.mp4', 'video', 'done'],
        ['scan.pdf', 'document', 'done'],
      ]);
      expect(queue.summary()).toMatchObject({ skipped: 1, archives: [], unopened: [] });
      expect(queue.lastRun()).toMatchObject({ done: 3, skipped: 1 });
      expect(api.init.mock.calls[0]![0]).toMatchObject({
        originalName: 'a.jpg',
        size: 5,
        mime: 'image/jpeg',
        fileModifiedAt: '2020-05-06T07:08:09.000Z',
      });
    });

    it('sends no date for a file without one', async () => {
      readZip.mockResolvedValue([source('a.jpg', undefined, null)]);
      const { queue } = setup();
      await queue.add([zip()]);
      await finish();
      expect(api.init.mock.calls[0]![0]).not.toHaveProperty('fileModifiedAt');
    });

    it('in Documents, gives its PDFs and images as documents', async () => {
      readZip.mockResolvedValue([source('a.jpg'), source('clip.mp4')]);
      const { queue } = setup();
      expect(await queue.add([zip()], 'document')).toBe(1);
      await finish();
      expect(queue.items()).toMatchObject([{ name: 'a.jpg', kind: 'document' }]);
      expect(queue.lastRun()).toMatchObject({ skipped: 1, skippedPlace: 'documents' });
    });

    it('takes out at most two files at once', async () => {
      const release: (() => void)[] = [];
      api.putPart.mockImplementation(
        () => new Promise<string>((ok) => release.push(() => ok('etag'))),
      );
      const sources = ['a', 'b', 'c', 'd', 'e'].map((n) =>
        source(`${n}.jpg`, async () => new File(['1234'], `${n}.jpg`)),
      );
      readZip.mockResolvedValue(sources);
      const { queue } = setup();
      await queue.add([zip()]);
      await settle();
      const opened = () => sources.filter((s) => s.open.mock.calls.length > 0).length;
      expect(opened()).toBe(2);
      release[0]!();
      await settle();
      expect(opened()).toBe(3);
    });

    it('takes a failed file out again on retry', async () => {
      const bad = source('a.jpg');
      bad.open.mockRejectedValueOnce(new ZipEntryError('Invalid CRC32'));
      readZip.mockResolvedValue([bad, source('b.jpg')]);
      const { queue } = setup();
      await queue.add([zip()]);
      await finish();
      expect(queue.items()).toMatchObject([{ step: 'failed', error: 'unpack' }, { step: 'done' }]);
      queue.retryFailed();
      await finish();
      expect(queue.items()[0]).toMatchObject({ step: 'done', error: null });
      expect(bad.open).toHaveBeenCalledTimes(2);
    });

    it('inside a ZIP is an archive to unpack', async () => {
      readZip.mockResolvedValue([source('inner.zip'), source('a.jpg')]);
      const { queue } = setup();
      await queue.add([zip()]);
      await finish();
      expect(queue.summary()).toMatchObject({ archives: ['inner.zip'], skipped: 0, total: 1 });
      expect(readZip).toHaveBeenCalledTimes(1);
      expect(queue.lastRun()).toMatchObject({ done: 1, archives: ['inner.zip'] });
      // Alone, it is said at once; the next run starts clean.
      const seen: unknown[] = [];
      queue.skippedAlone.subscribe((skip) => seen.push(skip));
      readZip.mockResolvedValue([source('inner.zip')]);
      await queue.add([zip()]);
      expect(seen).toEqual([{ count: 0, place: 'media', unopened: [], archives: ['inner.zip'] }]);
      queue.add([file('b.jpg')]);
      await finish();
      expect(queue.lastRun()!.archives).toEqual([]);
    });

    it('does not mark the run before it as shown while it is read', async () => {
      const { queue } = setup();
      queue.add([file('a.jpg')]);
      await finish();
      const read = heldRead();
      const added = queue.add([zip()]);
      expect(await queue.shareLastRun()).toEqual([]);
      read([]);
      await added;
      expect(queue.lastRun()).toMatchObject({ shared: false, assetIds: ['x'] });
    });

    it('counts as active while it is read', async () => {
      const read = heldRead();
      const { queue } = setup();
      const added = queue.add([zip()]);
      TestBed.tick();
      expect(queue.summary()).toMatchObject({ total: 1, active: 1 });
      expect(queue.unsent()).toBe(1);
      expect(queue.progress()).toBe(0);
      expect(queue.lastRun()).toBeNull();
      const leaving = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(leaving);
      expect(leaving.defaultPrevented).toBe(true);
      read([source('a.jpg'), source('b.jpg')]);
      await added;
      expect(queue.summary()).toMatchObject({ total: 2, active: 2 });
      await finish();
      expect(queue.lastRun()).toMatchObject({ total: 2, done: 2 });
    });

    it('that cannot be opened is named, and the rest uploads', async () => {
      readZip.mockRejectedValue(new Error('File format is not recognized'));
      const { queue } = setup();
      expect(await queue.add([zip(), file('b.jpg')])).toBe(1);
      await finish();
      expect(queue.summary().unopened).toEqual(['photos.zip']);
      expect(queue.lastRun()).toMatchObject({ total: 1, done: 1, unopened: ['photos.zip'] });
      // The next run starts clean; the summary keeps the name.
      queue.add([file('c.jpg')]);
      await finish();
      expect(queue.lastRun()!.unopened).toEqual([]);
      expect(queue.summary().unopened).toEqual(['photos.zip']);
    });

    it('that is broken leaves the run before it as it was', async () => {
      const { queue } = setup();
      const seen: unknown[] = [];
      queue.skippedAlone.subscribe((skip) => seen.push(skip));
      queue.add([file('a.jpg')]);
      await finish();
      const before = queue.lastRun()!;
      expect(before.assetIds).toEqual(['x']);
      const read = heldRead();
      readZip.mockRejectedValue(new Error('broken'));
      const second = queue.add([zip('empty.zip'), zip()]);
      expect(queue.lastRun()).toBeNull();
      expect(queue.progress()).toBe(0);
      read([]);
      expect(await second).toBe(0);
      expect(queue.lastRun()).toEqual(before);
      expect(seen).toEqual([{ count: 1, place: 'media', unopened: ['photos.zip'], archives: [] }]);
    });

    it('with nothing to upload says so', async () => {
      const { queue } = setup();
      const seen: unknown[] = [];
      queue.skippedAlone.subscribe((skip) => seen.push(skip));
      expect(await queue.add([zip()])).toBe(0);
      expect(seen).toEqual([{ count: 1, place: 'media', unopened: [], archives: [] }]);
      expect(queue.summary()).toMatchObject({ total: 0, active: 0, skipped: 1 });
    });

    it('is in one run with a photo that is done before it is read', async () => {
      const read = heldRead();
      const { queue } = setup();
      const added = queue.add([zip(), file('a.jpg')]);
      await finish();
      expect(queue.items()).toMatchObject([{ name: 'a.jpg', step: 'done' }]);
      expect(queue.lastRun()).toBeNull();
      read([source('b.jpg')]);
      await added;
      await finish();
      expect(queue.lastRun()).toMatchObject({ total: 2, done: 2 });
    });

    it('still being read is dropped when the family changes', async () => {
      const read = heldRead();
      const { queue } = setup();
      const added = queue.add([zip()]);
      TestBed.tick();
      family.set({ id: 'family-2' });
      TestBed.tick();
      expect(queue.summary().active).toBe(0);
      read([source('a.jpg')]);
      expect(await added).toBe(0);
      await finish();
      expect(queue.items()).toEqual([]);
      expect(queue.summary()).toMatchObject({ total: 0, active: 0, unopened: [] });
      expect(api.init).not.toHaveBeenCalled();
    });
  });

  it('gives each run its own id', async () => {
    const { queue } = setup();
    queue.add([file('a.jpg')]);
    await finish();
    const first = queue.lastRun()!.id;
    queue.add([file('b.jpg')]);
    await finish();
    expect(queue.lastRun()!.id).not.toBe(first);
  });

  it('ends done with stillProcessing after 10 minutes of verifying', async () => {
    api.status.mockResolvedValue({ status: 'verifying' });
    const { queue } = setup();
    queue.add([file('a.jpg', 3)]);
    await settle();
    await vi.advanceTimersByTimeAsync(9 * 60 * 1000);
    await settle();
    expect(queue.items()[0]!.step).toBe('verifying');
    await vi.advanceTimersByTimeAsync(60 * 1000);
    await settle();
    expect(queue.items()[0]).toMatchObject({ step: 'done', stillProcessing: true, assetId: null });
    // Its asset is not known yet, so there is nothing to show to the family.
    expect(queue.lastRun()?.assetIds).toEqual([]);
  });

  it('retry restarts a failed file and skips hashing when the hash is known', async () => {
    api.init.mockRejectedValueOnce(httpError(500, 'INTERNAL'));
    const { queue } = setup();
    queue.add([file('a.jpg', 3)]);
    await settle();
    const [item] = queue.items();
    expect(item!.step).toBe('failed');
    queue.retry(item!.id);
    await finish();
    expect(queue.items()[0]!.step).toBe('done');
    expect(hash.hash).toHaveBeenCalledTimes(1);
    expect(api.init).toHaveBeenCalledTimes(2);
  });

  it('retryFailed restarts every failed file', async () => {
    api.init.mockRejectedValueOnce(httpError(0)).mockRejectedValueOnce(httpError(0));
    const { queue } = setup();
    queue.add([file('a.jpg', 3), file('b.jpg', 3)]);
    await settle();
    expect(queue.summary().failed).toBe(2);
    queue.retryFailed();
    await finish();
    expect(queue.items().map((i) => i.step)).toEqual(['done', 'done']);
  });

  it('reports bytes-weighted progress while active and null when idle', async () => {
    api.init.mockResolvedValueOnce({ status: 'exists', assetId: 'a1', kind: 'photo' as const });
    let release: (hex: string) => void = () => undefined;
    hash.hash
      .mockImplementationOnce(async () => SHA)
      .mockImplementationOnce(
        () =>
          new Promise<string>((ok) => {
            release = ok;
          }),
      );
    const { queue } = setup();
    expect(queue.progress()).toBeNull();
    queue.add([file('a.jpg', 10), file('b.jpg', 30)]);
    await settle();
    expect(queue.progress()).toBeCloseTo(10 / 40);
    release(SHA);
    await finish();
    expect(queue.progress()).toBeNull();
  });

  it('takes files from UploadHub.enqueue', async () => {
    const { queue, hub } = setup();
    hub.enqueue([file('a.jpg', 3)]);
    await finish();
    expect(queue.items()[0]).toMatchObject({ name: 'a.jpg', step: 'done' });
  });
  it('tells UploadHub how many files it took', async () => {
    const { hub } = setup();
    readZip.mockResolvedValue([source('b.jpg'), source('c.jpg')]);
    const files = [file('a.jpg', 3), file('notes.txt', 3, 'text/plain')];
    expect(await hub.enqueue(files)).toBe(1);
    expect(await hub.enqueue([file('notes.txt', 3, 'text/plain')])).toBe(0);
    expect(await hub.enqueue([...files, zip()])).toBe(3);
    await finish();
  });
  it('refreshes part URLs once when storage rejects an expired URL with 400 (Garage)', async () => {
    api.putPart.mockRejectedValueOnce(httpError(400));
    const { queue } = setup();
    queue.add([file('a.jpg', 4)]);
    await finish();
    expect(api.parts).toHaveBeenCalledWith('u-a.jpg', [1]);
    expect(api.putPart).toHaveBeenLastCalledWith('fresh/1', expect.anything(), expect.anything());
    expect(queue.items()[0]!.step).toBe('done');
  });

  it('frees the upload slot while a completed file is verified', async () => {
    api.status.mockResolvedValue({ status: 'verifying' });
    const { queue } = setup();
    queue.add([file('a.jpg', 4), file('b.jpg', 4), file('c.jpg', 4)]);
    await settle();
    expect(api.init).toHaveBeenCalledTimes(3);
    expect(api.complete).toHaveBeenCalledTimes(3);
    expect(queue.items().map((item) => item.step)).toEqual(['verifying', 'verifying', 'verifying']);
  });

  it('counts as unsent what a reset would lose, not files the server is verifying', async () => {
    api.status.mockResolvedValue({ status: 'verifying' });
    const { queue } = setup();
    expect(queue.unsent()).toBe(0);
    queue.add([file('a.jpg'), file('b.jpg'), file('c.jpg')]);
    expect(queue.unsent()).toBe(3);
    await settle();
    expect(queue.items().map((i) => i.step)).toEqual(['verifying', 'verifying', 'verifying']);
    expect(queue.unsent()).toBe(0);
  });

  it('drops the queue and stops the uploads when the account changes', async () => {
    let releaseHash!: () => void;
    hash.hash.mockImplementationOnce(
      () => new Promise<string>((resolve) => (releaseHash = () => resolve(SHA))),
    );
    const { queue } = setup();
    queue.add([file('a.jpg', 4), file('b.jpg', 4), file('c.jpg', 4)]);
    await settle();
    user.set(null);
    TestBed.tick();
    expect(queue.items()).toEqual([]);
    expect(queue.summary()).toMatchObject({ total: 0, active: 0, skipped: 0, archives: [] });
    user.set({ id: 'user-b' });
    TestBed.tick();
    releaseHash();
    await finish();
    expect(api.init).not.toHaveBeenCalled();
    expect(queue.items()).toEqual([]);
  });

  it('stops a file mid-upload when the account changes, before it completes', async () => {
    let releasePut!: () => void;
    api.putPart.mockImplementationOnce(
      () => new Promise<string>((resolve) => (releasePut = () => resolve('etag'))),
    );
    const { queue } = setup();
    queue.add([file('a.jpg', 4)]);
    await settle();
    expect(api.putPart).toHaveBeenCalledTimes(1);
    family.set({ id: 'family-2' });
    TestBed.tick();
    releasePut();
    await finish();
    expect(api.complete).not.toHaveBeenCalled();
    expect(queue.items()).toEqual([]);
  });
  it('reports the result of a finished run, counting only that run', async () => {
    api.init.mockImplementation(async (body: UploadInitRequest) => {
      if (body.originalName === 'a.jpg')
        return { status: 'exists', assetId: 'a1', kind: 'photo' as const };
      if (body.originalName === 'c.jpg') throw httpError(415);
      return {
        status: 'upload',
        uploadId: `u-${body.originalName}`,
        partSize: PART,
        parts: urls(1),
      };
    });
    const { queue } = setup();
    expect(queue.lastRun()).toBeNull();
    queue.add([file('a.jpg', 4), file('b.jpg', 4), file('c.jpg', 4)]);
    await settle();
    expect(queue.lastRun()).toBeNull();
    await finish();
    expect(queue.lastRun()).toEqual({
      id: expect.any(Number),
      total: 3,
      done: 1,
      duplicates: 1,
      failed: 1,
      assetIds: ['x'],
      shared: false,
      documents: false,
      convertible: 0,
      skipped: 0,
      skippedPlace: 'media',
      unopened: [],
      archives: [],
    });
    api.init.mockImplementation(async (body: UploadInitRequest) => ({
      status: 'upload',
      uploadId: `u-${body.originalName}`,
      partSize: PART,
      parts: urls(1),
    }));
    queue.retry(queue.items()[2]!.id);
    expect(queue.lastRun()).toBeNull();
    await finish();
    expect(queue.lastRun()).toEqual({
      id: expect.any(Number),
      total: 1,
      done: 1,
      duplicates: 0,
      failed: 0,
      assetIds: ['x'],
      shared: false,
      documents: false,
      convertible: 0,
      skipped: 0,
      skippedPlace: 'media',
      unopened: [],
      archives: [],
    });
  });

  it('shows the last run to the family, and Undo makes it private again', async () => {
    api.status
      .mockResolvedValueOnce({ status: 'done', assetId: 'asset-a' })
      .mockResolvedValueOnce({ status: 'done', assetId: 'asset-b' });
    const { queue } = setup();
    queue.add([file('a.jpg', 4), file('b.jpg', 4)]);
    await finish();
    expect(queue.items().map((i) => i.assetId)).toEqual(['asset-a', 'asset-b']);
    expect(await queue.shareLastRun()).toEqual(['asset-a', 'asset-b']);
    expect(api.setVisibility).toHaveBeenCalledWith(['asset-a', 'asset-b'], 'family', false);
    expect(queue.lastRun()?.shared).toBe(true);
    await queue.unshare(['asset-a', 'asset-b']);
    expect(api.setVisibility).toHaveBeenLastCalledWith(['asset-a', 'asset-b'], 'private', true);
    expect(queue.lastRun()?.shared).toBe(false);
  });

  it('sharing and undoing tell the hub, so the timeline reloads', async () => {
    const { queue, hub } = setup();
    queue.add([file('a.jpg', 4)]);
    await finish();
    const before = hub.changed();
    await queue.shareLastRun();
    expect(hub.changed()).toBe(before + 1);
    await queue.unshare(['x']);
    expect(hub.changed()).toBe(before + 2);
  });

  it('a new run is not shared yet', async () => {
    const { queue } = setup();
    queue.add([file('a.jpg', 4)]);
    await finish();
    await queue.shareLastRun();
    queue.add([file('b.jpg', 4)]);
    await finish();
    expect(queue.lastRun()).toMatchObject({ total: 1, shared: false });
  });
});
