import { TestBed } from '@angular/core/testing';
import type { AssetDetails, AssetNeighbors } from '@swarm-keeper/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewerApi } from './viewer-api';
import { PANEL_KEY, PRELOAD, VIEWER_POLL_MS, ViewerStore } from './viewer.store';

const details = (id: string, change: Partial<AssetDetails> = {}): AssetDetails => ({
  id,
  kind: 'photo',
  originalName: `${id}.jpg`,
  canDelete: true,
  visibility: 'family',
  canChangeVisibility: true,
  takenAt: null,
  fileModifiedAt: null,
  uploadedAt: '2026-12-01T10:00:00.000Z',
  uploadedBy: { name: 'Marina' },
  mime: 'image/jpeg',
  size: 1000,
  width: 300,
  height: 200,
  durationMs: null,
  camera: null,
  video: null,
  ...change,
});

/** Answers per id; a deferred answer resolves when the test says so. */
class FakeApi {
  neighborsOf: Record<string, AssetNeighbors> = {
    a: { previous: null, next: 'b' },
    b: { previous: 'a', next: 'c' },
    c: { previous: 'b', next: null },
  };
  overrides: Record<string, () => Promise<AssetDetails>> = {};
  details = vi.fn((id: string) => this.overrides[id]?.() ?? Promise.resolve(details(id)));
  albumNeighbors: Record<string, AssetNeighbors & { canRemove: boolean; isCover: boolean }> = {};
  neighbors = vi.fn(async (id: string, albumId?: string | null) => {
    if (albumId) {
      const found = this.albumNeighbors[id];
      if (!found) throw { status: 404 };
      return found;
    }
    return this.neighborsOf[id] ?? { previous: null, next: null };
  });
  deleteAssets = vi.fn(async (ids: string[]) => ({ deleted: ids }));
  restoreAssets = vi.fn(async (ids: string[]) => ({ restored: ids, alreadyLive: [] }));
  setVisibility = vi.fn<
    (ids: string[], visibility: 'private' | 'family') => Promise<{ changed: string[] }>
  >(async (ids) => ({ changed: ids }));
}

async function settle() {
  for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

describe('ViewerStore', () => {
  let api: FakeApi;
  let preloaded: string[];

  function setup() {
    TestBed.configureTestingModule({
      providers: [
        ViewerStore,
        { provide: ViewerApi, useValue: api },
        { provide: PRELOAD, useValue: (url: string) => preloaded.push(url) },
      ],
    });
    return TestBed.inject(ViewerStore);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.resetTestingModule();
    sessionStorage.clear();
    api = new FakeApi();
    preloaded = [];
  });
  afterEach(() => vi.useRealTimers());

  it('show loads details and neighbors together', async () => {
    const store = setup();
    store.show('b');
    expect(store.status()).toBe('loading');
    expect(store.id()).toBe('b');
    await settle();
    expect(store.status()).toBe('ready');
    expect(store.details()?.id).toBe('b');
    expect(store.previousId()).toBe('a');
    expect(store.nextId()).toBe('c');
  });

  it('ignores details that arrive for an id no longer shown', async () => {
    let release!: (d: AssetDetails) => void;
    api.overrides['a'] = () => new Promise((resolve) => (release = resolve));
    const store = setup();
    store.show('a');
    await settle();
    store.show('b');
    await settle();
    release(details('a'));
    await settle();
    expect(store.id()).toBe('b');
    expect(store.details()?.id).toBe('b');
    expect(store.nextId()).toBe('c');
  });

  it('a 404 makes the status missing, another error makes it error', async () => {
    api.overrides['gone'] = () => Promise.reject({ status: 404 });
    api.overrides['down'] = () => Promise.reject({ status: 500 });
    const store = setup();
    store.show('gone');
    await settle();
    expect(store.status()).toBe('missing');
    store.show('down');
    await settle();
    expect(store.status()).toBe('error');
  });

  it('polls a processing video every 5 s and stops when it is ready', async () => {
    let status: 'processing' | 'ready' = 'processing';
    api.overrides['v'] = async () => details('v', { kind: 'video', video: { status } });
    const store = setup();
    store.show('v');
    await settle();
    expect(store.details()?.video?.status).toBe('processing');
    expect(api.details).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(VIEWER_POLL_MS);
    expect(api.details).toHaveBeenCalledTimes(2);
    status = 'ready';
    await vi.advanceTimersByTimeAsync(VIEWER_POLL_MS);
    expect(store.details()?.video?.status).toBe('ready');
    await vi.advanceTimersByTimeAsync(VIEWER_POLL_MS * 3);
    expect(api.details).toHaveBeenCalledTimes(3);
  });

  it('stops polling when another asset is shown', async () => {
    api.overrides['v'] = async () =>
      details('v', { kind: 'video', video: { status: 'processing' } });
    const store = setup();
    store.show('v');
    await settle();
    store.show('a');
    await settle();
    const calls = api.details.mock.calls.length;
    await vi.advanceTimersByTimeAsync(VIEWER_POLL_MS * 3);
    expect(api.details.mock.calls.length).toBe(calls);
  });

  it("prefetches the neighbours' previews and details", async () => {
    const store = setup();
    store.show('b');
    await settle();
    expect(preloaded.sort()).toEqual(['/api/v1/assets/a/preview', '/api/v1/assets/c/preview']);
    api.details.mockClear();
    store.show('c');
    await settle();
    // Already fetched ahead.
    expect(api.details).not.toHaveBeenCalled();
    expect(store.details()?.id).toBe('c');
  });

  it('pages to a prefetched neighbour without another round trip', async () => {
    const store = setup();
    store.show('a');
    await settle();
    api.details.mockImplementation(() => new Promise(() => undefined));
    api.neighbors.mockImplementation(() => new Promise(() => undefined));
    store.show('b');
    await settle();
    expect(store.status()).toBe('ready');
    expect(store.details()?.id).toBe('b');
    expect([store.previousId(), store.nextId()]).toEqual(['a', 'c']);
  });

  it('shows the details without waiting for the neighbours', async () => {
    api.neighbors.mockImplementation(() => new Promise(() => undefined));
    const store = setup();
    store.show('b');
    await settle();
    expect(store.status()).toBe('ready');
    expect(store.details()?.id).toBe('b');
    expect(store.neighbors()).toBeNull();
  });

  it('remembers the panel for the session', () => {
    const store = setup();
    expect(store.panelOpen()).toBe(false);
    store.togglePanel();
    expect(store.panelOpen()).toBe(true);
    expect(sessionStorage.getItem(PANEL_KEY)).toBe('open');
    TestBed.resetTestingModule();
    expect(setup().panelOpen()).toBe(true);
  });

  it('remove deletes the shown asset and forgets what it cached about the neighbourhood', async () => {
    const store = setup();
    await store.show('b');
    await settle();
    await store.show('c');
    await settle();
    await store.show('b');
    await settle();
    await store.remove();
    expect(api.deleteAssets).toHaveBeenCalledWith(['b']);
    // c's cached neighbours still name b: the next visit asks again.
    api.neighborsOf['c'] = { previous: 'a', next: null };
    await store.show('c');
    await settle();
    expect(store.previousId()).toBe('a');
  });

  it('setVisibility changes the shown asset and what was cached about it', async () => {
    const store = setup();
    await store.show('b');
    await settle();
    expect(await store.setVisibility('private')).toEqual(['b']);
    expect(api.setVisibility).toHaveBeenCalledWith(['b'], 'private');
    expect(store.details()?.visibility).toBe('private');
    await store.show('c');
    await settle();
    await store.show('b');
    await settle();
    expect(store.details()?.visibility).toBe('private');
    expect(api.details.mock.calls.filter(([id]) => id === 'b')).toHaveLength(1);
  });

  it('setVisibility leaves the details alone when nothing changed', async () => {
    const store = setup();
    await store.show('b');
    await settle();
    api.setVisibility.mockResolvedValueOnce({ changed: [] });
    expect(await store.setVisibility('private')).toEqual([]);
    expect(store.details()?.visibility).toBe('family');
  });

  it('restore brings an asset back', async () => {
    const store = setup();
    await store.restore('b');
    expect(api.restoreAssets).toHaveBeenCalledWith(['b']);
  });

  describe('in an album', () => {
    beforeEach(() => {
      api.albumNeighbors = {
        a: { previous: null, next: 'c', canRemove: true, isCover: false },
        c: { previous: 'a', next: null, canRemove: false, isCover: true },
      };
    });

    it("pages in the album's order and knows what the caller may do", async () => {
      const store = setup();
      store.setAlbum('alb');
      store.show('a');
      await settle();
      expect(api.neighbors).toHaveBeenCalledWith('a', 'alb');
      expect(store.nextId()).toBe('c');
      expect(store.albumActions()).toEqual({ canRemove: true, isCover: false });
    });

    it('a photo no longer in the album is missing', async () => {
      const store = setup();
      store.setAlbum('alb');
      store.show('b');
      await settle();
      expect(store.status()).toBe('missing');
    });

    it('the timeline has no album actions', async () => {
      const store = setup();
      store.show('b');
      await settle();
      expect(store.albumActions()).toBeNull();
      expect(api.neighbors).toHaveBeenCalledWith('b', null);
    });
  });
});
