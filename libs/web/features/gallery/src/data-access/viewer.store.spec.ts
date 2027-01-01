import { TestBed } from '@angular/core/testing';
import type { AssetDetails, AssetNeighbors } from '@swarm-keeper/api-client';
import { PictureChanges, TagsApi } from '@swarm-keeper/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FaceChanges } from './face-changes';
import { FavoriteMarks } from './favorite-marks';
import { PlaceEdits } from './place-edits';
import { PlacesApi } from './places-api';
import { TagEdits } from './tag-edits';
import { FakePlacesApi, FakeTagsApi } from './testing';
import { TimelineApi } from './timeline-api';
import type { FilterQuery } from './timeline-filter';
import { ViewerApi } from './viewer-api';
import { PhotoChanges } from './photo-changes';
import { PANEL_KEY, PRELOAD, VIEWER_POLL_MS, ViewerStore } from './viewer.store';
import { WordChanges } from './word-changes';

const details = (id: string, change: Partial<AssetDetails> = {}): AssetDetails => ({
  id,
  kind: 'photo',
  originalName: `${id}.jpg`,
  canDelete: true,
  visibility: 'family',
  canChangeVisibility: true,
  favorite: false,
  description: null,
  tags: [],
  canDescribe: true,
  edits: { turn: 0, wanted: null, failed: false, pictureVersion: 0, width: 300, height: 200 },
  takenAt: null,
  fileModifiedAt: null,
  uploadedAt: '2026-12-01T10:00:00.000Z',
  uploadedBy: { name: 'Marina' },
  mime: 'image/jpeg',
  size: 1000,
  width: 300,
  height: 200,
  durationMs: null,
  place: null,
  camera: null,
  video: null,
  ...change,
});

const COMO = { latitude: 45.8, longitude: 9.1 };

/** Answers per id; a deferred answer resolves when the test says so. */
class FakeApi {
  neighborsOf: Record<string, AssetNeighbors> = {
    a: { previous: null, next: 'b' },
    b: { previous: 'a', next: 'c' },
    c: { previous: 'b', next: null },
  };
  overrides: Record<string, () => Promise<AssetDetails>> = {};
  details = vi.fn((id: string) => this.overrides[id]?.() ?? Promise.resolve(this.answer(id)));
  answer = (id: string) =>
    details(id, {
      favorite: this.stars.has(id),
      tags: this.tagged.tags[id] ?? [],
      description: this.words[id] ?? null,
      place: this.placeOf(id),
    });
  private placeOf(id: string): AssetDetails['place'] {
    const spot = this.located.places[id];
    const nowhere = { town: null, region: null, country: null };
    return spot ? { ...spot, ...nowhere, cell: '24.9.7', byHand: true } : null;
  }
  readonly tagged = new FakeTagsApi();
  /** The places given by hand. */
  readonly located = new FakePlacesApi();
  words: Record<string, string | null> = {};
  describe = vi.fn(async (id: string, description: string | null) => {
    this.words[id] = description;
    return this.answer(id);
  });
  albumNeighbors: Record<string, AssetNeighbors & { canRemove: boolean; isCover: boolean }> = {};
  /** The timeline's order, and what of it the family sees: asked for private photos, it is skipped. */
  order = ['a', 'b', 'c'];
  family = new Set<string>();
  /** The caller's favorites; the marks reach them only when they are saved. */
  stars = new Set<string>();
  /** Who is named on each photo. */
  named: Record<string, string[]> = {};
  /** What the search finds, when there is one. */
  found = new Set<string>();
  setFavorite = vi.fn(async (ids: string[], favorite: boolean) => {
    for (const id of ids) {
      if (favorite) this.stars.add(id);
      else this.stars.delete(id);
    }
    return { changed: ids };
  });
  neighbors = vi.fn(async (id: string, albumId?: string | null, query: FilterQuery = {}) => {
    if (query.visibility === 'private' || query.favorite || query.person || query.tag || query.q) {
      const at = this.order.indexOf(id);
      const matches = (other: string) => {
        if (query.q) return this.found.has(other);
        if (query.tag) return query.tag.every((tag) => this.tagged.tags[other]?.includes(tag));
        if (query.person) return query.person.every((who) => this.named[other]?.includes(who));
        return query.favorite ? this.stars.has(other) : !this.family.has(other);
      };
      return {
        previous: this.order.slice(0, at).findLast(matches) ?? null,
        next: this.order.slice(at + 1).find(matches) ?? null,
      };
    }
    if (albumId) {
      const found = this.albumNeighbors[id];
      if (!found) throw { status: 404 };
      return found;
    }
    return this.neighborsOf[id] ?? { previous: null, next: null };
  });
  deleteAssets = vi.fn(async (ids: string[]) => ({ deleted: ids }));
  restoreAssets = vi.fn(async (ids: string[]) => ({ restored: ids, alreadyLive: [] }));
  setKind = vi.fn(async (ids: string[]) => ({ changed: ids }));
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
        { provide: TimelineApi, useValue: api },
        { provide: TagsApi, useValue: api.tagged },
        { provide: PlacesApi, useValue: api.located },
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
    const turned = { turn: 90, wanted: null, failed: false, pictureVersion: 3 } as const;
    const read = api.details.getMockImplementation()!;
    api.details.mockImplementation(async (id) =>
      id === 'a' ? details('a', { edits: { ...turned, width: 200, height: 300 } }) : read(id),
    );
    store.show('b');
    await settle();
    expect(preloaded.sort()).toEqual(['/api/v1/assets/a/preview?v=3', '/api/v1/assets/c/preview']);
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
    expect(api.setVisibility).toHaveBeenCalledWith(['b'], 'private', false);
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

  it('tells of every photo that leaves the timeline or comes back, once the server has it', async () => {
    const store = setup();
    const told = vi.fn();
    const changes = TestBed.inject(PhotoChanges);
    TestBed.runInInjectionContext(() => changes.listen(told));
    await store.show('b');
    await settle();
    await store.remove();
    await store.restore('b');
    await store.makeDocument();
    await store.makePhoto('b');
    await store.setVisibility('private');
    expect(told).toHaveBeenCalledTimes(5);
    api.restoreAssets.mockRejectedValueOnce(new Error('offline'));
    await expect(store.restore('b')).rejects.toThrow('offline');
    expect(told).toHaveBeenCalledTimes(5);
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
      expect(api.neighbors).toHaveBeenCalledWith('a', 'alb', {});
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
      expect(api.neighbors).toHaveBeenCalledWith('b', null, {});
    });
  });

  describe('with a filter', () => {
    const PRIVATE = { visibility: 'private' } as const;

    /** Private photos a, b and c, with b shown; showing one to the family is remembered. */
    async function opened(id = 'b') {
      for (const own of api.order) {
        api.overrides[own] = async () =>
          details(own, { visibility: api.family.has(own) ? 'family' : 'private' });
      }
      api.setVisibility.mockImplementation(async (ids, visibility) => {
        for (const own of ids) {
          if (visibility === 'family') api.family.add(own);
          else api.family.delete(own);
        }
        return { changed: ids };
      });
      const store = setup();
      store.setFilter(PRIVATE);
      store.show(id);
      await settle();
      return store;
    }

    it('asks for neighbours by the filter', async () => {
      api.family.add('b');
      const store = await opened('a');
      expect(api.neighbors).toHaveBeenCalledWith('a', null, PRIVATE);
      expect(store.nextId()).toBe('c');
    });

    it('another filter forgets the neighbours', async () => {
      api.family.add('b');
      const store = await opened('a');
      store.setFilter({});
      store.show('a');
      await settle();
      expect(store.nextId()).toBe('b');
    });

    it('a photo shown to the family is not paged back to', async () => {
      const store = await opened('b');
      await store.setVisibility('family');
      expect(store.id()).toBe('b');
      expect(store.nextId()).toBe('c');
      store.show('c');
      await settle();
      expect(store.previousId()).toBe('a');
    });

    it('Undo reads the neighbours of the photo now on the screen again', async () => {
      const store = await opened('b');
      await store.setVisibility('family');
      store.show('c');
      await settle();
      expect(store.previousId()).toBe('a');
      await store.setVisibility('private', ['b']);
      await settle();
      expect(store.id()).toBe('c');
      expect(store.previousId()).toBe('b');
    });

    it('neighbours that cannot be read again stay as they were', async () => {
      const store = await opened('c');
      api.neighbors.mockRejectedValueOnce(new Error('offline'));
      await store.setVisibility('family', ['b']);
      await settle();
      expect([store.previousId(), store.status()]).toEqual(['b', 'ready']);
    });

    it('lands on the photo shown while it matches', async () => {
      expect((await opened('b')).landing()).toBe('b');
    });

    it('lands on the next photo, else the previous, else itself, once it does not', async () => {
      const store = await opened('b');
      await store.setVisibility('family');
      expect(store.landing()).toBe('c');
      store.show('c');
      await settle();
      await store.setVisibility('family');
      expect(store.landing()).toBe('a');
      store.show('a');
      await settle();
      await store.setVisibility('family');
      expect(store.landing()).toBe('a');
      expect([store.previousId(), store.nextId()]).toEqual([null, null]);
    });

    it('lands on the photo shown under any other filter', async () => {
      const store = await opened('b');
      store.setFilter({ owner: 'me' });
      await store.setVisibility('family');
      expect(store.landing()).toBe('b');
    });
  });

  describe('favorites', () => {
    const mark = (ids: string[], favorite: boolean) =>
      TestBed.inject(FavoriteMarks).set(ids, favorite);

    /** The next mark waits until it is released, and reaches the server only then. */
    function holdMark(): (fail?: boolean) => void {
      const save = api.setFavorite.getMockImplementation()!;
      let release!: (fail?: boolean) => void;
      api.setFavorite.mockImplementationOnce(
        (ids, favorite) =>
          new Promise((resolve, reject) => {
            release = (fail) =>
              fail ? reject(new Error('offline')) : resolve(save(ids, favorite));
          }),
      );
      return (fail) => release(fail);
    }

    /** The next answer of `method` is what was true when it was asked, given when released. */
    function holdAnswer(method: 'details' | 'neighbors'): () => void {
      const ask = api[method].getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
      let release!: () => void;
      (api[method] as ReturnType<typeof vi.fn>).mockImplementationOnce((...args: unknown[]) => {
        const answer = ask(...args);
        return new Promise((resolve) => (release = () => resolve(answer)));
      });
      return () => release();
    }

    async function opened(id: string, query: FilterQuery = {}, ...stars: string[]) {
      api.stars = new Set(stars);
      const store = setup();
      store.setFilter(query);
      store.show(id);
      await settle();
      return store;
    }

    it('a mark shows on the photo on screen, and goes back when refused', async () => {
      const store = await opened('b');
      const release = holdMark();
      mark(['b'], true).catch(() => undefined);
      expect(store.details()!.favorite).toBe(true);
      await settle();
      release(true);
      await settle();
      expect(store.details()!.favorite).toBe(false);
      store.show('b');
      await settle();
      expect(store.details()!.favorite).toBe(false);
    });

    it('a photo seen before and marked elsewhere is asked for again', async () => {
      const store = await opened('a');
      store.show('c');
      await settle();
      await mark(['a'], true);
      store.show('a');
      await settle();
      expect(store.details()!.favorite).toBe(true);
    });

    it('a photo opened while its mark is on its way shows the star', async () => {
      const store = await opened('c');
      const save = holdMark();
      void mark(['a'], true);
      store.show('a');
      await settle();
      expect(store.details()!.favorite).toBe(true);
      save();
      await settle();
      expect(store.details()!.favorite).toBe(true);
    });

    it('details asked for before the mark was saved do not bring the old star back', async () => {
      const store = await opened('c');
      const [save, answer] = [holdMark(), holdAnswer('details')];
      void mark(['a'], true);
      store.show('a');
      await settle();
      save();
      await settle();
      answer();
      await settle();
      expect(store.status()).toBe('ready');
      expect(store.details()!.favorite).toBe(true);
    });

    it('neither does the check of a video still being processed', async () => {
      api.answer = (id) =>
        details(id, {
          kind: 'video',
          video: { status: 'processing' },
          favorite: api.stars.has(id),
        });
      const store = await opened('b');
      const answer = holdAnswer('details');
      await vi.advanceTimersByTimeAsync(VIEWER_POLL_MS);
      await mark(['b'], true);
      answer();
      await settle();
      expect(store.details()!.favorite).toBe(true);
    });

    it('under favorite the neighbours are read again once the mark is saved', async () => {
      const store = await opened('b', { favorite: true }, 'b', 'c');
      const release = holdMark();
      void mark(['a'], true);
      await settle();
      expect([store.previousId(), store.nextId()]).toEqual([null, 'c']);
      release();
      await settle();
      expect([store.previousId(), store.nextId()]).toEqual(['a', 'c']);
    });

    it('neighbours read again for a photo already left are dropped', async () => {
      const store = await opened('c', { favorite: true }, 'a', 'b', 'c');
      const answer = holdAnswer('neighbors');
      await mark(['b'], false);
      store.show('a');
      await settle();
      answer();
      await settle();
      expect([store.previousId(), store.nextId()]).toEqual([null, 'c']);
    });

    it('neighbours asked for before the mark was saved do not replace the later ones', async () => {
      const store = await opened('a', { favorite: true }, 'a');
      const answer = holdAnswer('neighbors');
      store.show('c');
      await settle();
      await mark(['b'], true);
      await settle();
      expect(store.previousId()).toBe('b');
      answer();
      await settle();
      expect(store.previousId()).toBe('b');
    });

    it('landing gives way to the next photo once the star is off under favorite', async () => {
      const store = await opened('b', { favorite: true }, 'a', 'b', 'c');
      expect(store.landing()).toBe('b');
      await mark(['b'], false);
      await settle();
      expect(store.id()).toBe('b');
      expect(store.landing()).toBe('c');
      await mark(['b'], true);
      expect(store.landing()).toBe('b');
    });

    it('without a filter a mark reads no neighbours', async () => {
      const store = await opened('b');
      api.neighbors.mockClear();
      await mark(['b'], true);
      await settle();
      expect(api.neighbors).not.toHaveBeenCalled();
      expect(store.landing()).toBe('b');
    });

    it('a photo on screen that turns out to be gone is missing', async () => {
      const store = await opened('b');
      api.setFavorite.mockRejectedValueOnce({
        error: { code: 'NOT_FOUND', params: { id: 'b' } },
      });
      await mark(['b'], true);
      expect(store.status()).toBe('missing');
      expect(store.details()).toBeNull();
    });
  });

  describe('people', () => {
    const BOTH = { person: ['valya', 'kolya'] };

    async function opened(id: string, query: FilterQuery = BOTH) {
      api.named = Object.fromEntries(api.order.map((one) => [one, ['valya', 'kolya']]));
      const store = setup();
      store.setFilter(query);
      store.show(id);
      await settle();
      api.neighbors.mockClear();
      return store;
    }
    /** What the server took, and what is known of it here. */
    async function answer(id: string, named: string[], known: string[] | null = named) {
      api.named[id] = named;
      TestBed.inject(FaceChanges).tell(id, known);
      await settle();
    }

    it('the photo without the name stays; the arrows and closing go on to the next that matches', async () => {
      const store = await opened('b');
      api.named['c'] = ['valya'];
      api.order = ['a', 'b', 'c', 'd'];
      api.named['d'] = ['kolya', 'petya', 'valya'];
      await answer('b', ['valya']);
      expect(store.id()).toBe('b');
      expect(store.status()).toBe('ready');
      expect([store.previousId(), store.nextId()]).toEqual(['a', 'd']);
      expect(store.landing()).toBe('d');
    });

    it('closing lands on it again once the name is back', async () => {
      const store = await opened('b');
      await answer('b', []);
      expect(store.landing()).toBe('c');
      await answer('b', ['kolya', 'valya']);
      expect(store.landing()).toBe('b');
    });

    it('the next photo is not taken for one that left', async () => {
      const store = await opened('b');
      await answer('b', []);
      store.show('c');
      await settle();
      expect(store.landing()).toBe('c');
      // An Undo about the one before it.
      await answer('b', ['valya', 'kolya'], null);
      expect(store.landing()).toBe('c');
      expect(store.previousId()).toBe('b');
    });

    it('without people in the filter nothing is read at once, only what was fetched ahead goes', async () => {
      const store = await opened('b', {});
      await answer('b', []);
      expect(api.neighbors).not.toHaveBeenCalled();
      expect(store.landing()).toBe('b');
      store.show('c');
      await settle();
      expect(api.neighbors).toHaveBeenCalledWith('c', null, {});
    });
  });

  describe('a search', () => {
    async function opened(query: FilterQuery) {
      api.found = new Set(['a', 'b', 'c']);
      const store = setup();
      store.setFilter(query);
      store.show('b');
      await settle();
      api.neighbors.mockClear();
      return store;
    }
    const tells: [string, () => unknown][] = [
      ['a tag', () => TestBed.inject(TagEdits).change(['b'], { add: ['Река'], remove: [] })],
      ['a face', () => TestBed.inject(FaceChanges).tell('b', ['valya'])],
      ['an album', () => TestBed.inject(WordChanges).tell()],
      ['a place', () => TestBed.inject(PlaceEdits).change(['b'], COMO, false)],
    ];

    it.each(tells)(
      '%s changed: the photo stays, the arrows go by what fits now',
      async (_, tell) => {
        const store = await opened({ q: 'дача' });
        api.found = new Set(['a']);
        void tell();
        await settle();
        expect(store.id()).toBe('b');
        expect(store.status()).toBe('ready');
        expect([store.previousId(), store.nextId()]).toEqual(['a', null]);
      },
    );

    it.each(tells)('without one, %s changed reads no neighbours', async (_, tell) => {
      await opened({});
      void tell();
      await settle();
      expect(api.neighbors).not.toHaveBeenCalled();
    });

    it('a saved description is told of; a refused one is not', async () => {
      const store = await opened({ q: 'дача' });
      const told = vi.fn();
      TestBed.runInInjectionContext(() => TestBed.inject(WordChanges).listen(told));
      api.found = new Set(['a']);
      await store.describe('b', 'Лодка');
      await settle();
      expect(told).toHaveBeenCalledOnce();
      expect(store.nextId()).toBeNull();
      api.describe.mockRejectedValueOnce({ status: 0 });
      await expect(store.describe('b', 'Река')).rejects.toEqual({ status: 0 });
      expect(told).toHaveBeenCalledOnce();
    });
  });

  describe('a place given by hand', () => {
    async function opened(id: string, query: FilterQuery = {}) {
      const store = setup();
      store.setFilter(query);
      store.show(id);
      await settle();
      return store;
    }
    const give = async (ids: string[], place: typeof COMO | null = COMO) => {
      const done = TestBed.inject(PlaceEdits).change(ids, place, false);
      await settle();
      return done;
    };

    it('is read again with its names; the photo and what is on its way stay', async () => {
      const store = await opened('b');
      let answer!: () => void;
      api.overrides['b'] = () =>
        new Promise((resolve) => (answer = () => resolve(api.answer('b'))));
      await give(['a', 'b']);
      expect(store.status()).toBe('ready');
      expect(store.details()).toMatchObject({ id: 'b', place: null });
      // A tag set meanwhile, after the server had answered.
      const asked = api.answer('b');
      api.overrides['b'] = async () => asked;
      void TestBed.inject(TagEdits).change(['b'], { add: ['Дача'], remove: [] });
      await settle();
      answer();
      await settle();
      expect(store.details()).toMatchObject({ place: { ...COMO, byHand: true }, tags: ['Дача'] });
      delete api.overrides['b'];
      store.show('a');
      await settle();
      expect(store.details()).toMatchObject({ id: 'a', place: COMO });
    });

    it('of other photos reads nothing now', async () => {
      const store = await opened('b');
      api.details.mockClear();
      await give(['c']);
      expect(api.details).not.toHaveBeenCalled();
      store.show('c');
      await settle();
      expect(store.details()!.place).toMatchObject(COMO);
    });

    it('answered after paging on says nothing about the next photo', async () => {
      const store = await opened('a');
      let answer!: () => void;
      api.overrides['a'] = () =>
        new Promise((resolve) => (answer = () => resolve(api.answer('a'))));
      await give(['a']);
      store.show('b');
      await settle();
      answer();
      await settle();
      expect(store.details()).toMatchObject({ id: 'b', place: null });
    });

    it('under a place: the arrows are read again, and closing lands on what is still there', async () => {
      const store = await opened('b', { place: 'none' });
      expect(store.landing()).toBe('b');
      api.neighbors.mockClear();
      const { changes } = await give(['b']);
      expect(api.neighbors).toHaveBeenCalled();
      expect(store.id()).toBe('b');
      expect(store.landing()).toBe('c');
      await TestBed.inject(PlaceEdits).undo(changes);
      await settle();
      expect(store.landing()).toBe('b');
    });

    it('elsewhere than the open circle, the photo has left it', async () => {
      api.located.places = { b: COMO };
      const store = await opened('b', { place: '24.9.7' });
      expect(store.landing()).toBe('b');
      await give(['b'], null);
      expect(store.landing()).toBe('c');
    });

    it('of a video asked about before it was given stays, once that answer comes', async () => {
      const video = (id: string) => ({
        ...api.answer(id),
        kind: 'video' as const,
        video: { status: 'processing' as const },
      });
      api.overrides['b'] = async () => video('b');
      const store = await opened('b');
      let answer!: () => void;
      const old = video('b');
      api.overrides['b'] = () => new Promise((resolve) => (answer = () => resolve(old)));
      await vi.advanceTimersByTimeAsync(VIEWER_POLL_MS);
      api.overrides['b'] = async () => video('b');
      await give(['b']);
      expect(store.details()!.place).toMatchObject(COMO);
      answer();
      await settle();
      expect(store.details()!.place).toMatchObject(COMO);
    });

    it('a photo gone meanwhile is missing', async () => {
      const store = await opened('b');
      api.located.gone.add('b');
      await give(['b']);
      expect(store.status()).toBe('missing');
    });
  });

  describe('the description and the tags', () => {
    async function opened(id: string, query: FilterQuery = {}) {
      const store = setup();
      store.setFilter(query);
      store.show(id);
      await settle();
      return store;
    }
    const change = async (ids: string[], add: string[], remove: string[] = []) => {
      const done = TestBed.inject(TagEdits).change(ids, { add, remove });
      await settle();
      return done;
    };
    /** What is asked for next waits until it is released. */
    function hold() {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      return { held, release: async () => (release(), settle()) };
    }

    it('the shown photo’s tags follow, sorted, in the spelling given', async () => {
      api.tagged.tags = { b: ['Дача', 'Река'] };
      const store = await opened('b');
      await change(['a', 'b'], ['лето', 'Вечер'], ['РЕКА']);
      expect(store.details()!.tags).toEqual(['Вечер', 'Дача', 'лето']);
      await change(['a'], ['Море']);
      expect(store.details()!.tags).toEqual(['Вечер', 'Дача', 'лето']);
      expect(store.landing()).toBe('b');
    });

    it('a change answered after paging on lands on the photo it was made on, and shows on paging back', async () => {
      const store = await opened('a');
      const { held, release } = hold();
      api.tagged.before = () => held;
      void TestBed.inject(TagEdits).change(['a'], { add: ['Дача'], remove: [] });
      store.show('b');
      await settle();
      await release();
      expect(store.details()).toMatchObject({ id: 'b', tags: [] });
      store.show('a');
      await settle();
      expect(store.details()).toMatchObject({ id: 'a', tags: ['Дача'] });
    });

    it('describe changes the words alone: a star on its way stays', async () => {
      const store = await opened('b');
      const { held, release } = hold();
      api.setFavorite.mockImplementationOnce(async (ids) => {
        await held;
        api.stars.add(ids[0]!);
        return { changed: ids };
      });
      void TestBed.inject(FavoriteMarks).set(['b'], true);
      await store.describe('b', 'Лодка');
      expect(api.describe).toHaveBeenCalledExactlyOnceWith('b', 'Лодка');
      expect(store.details()).toMatchObject({ description: 'Лодка', favorite: true });
      await release();
      store.show('a');
      await settle();
      store.show('b');
      await settle();
      expect(store.details()).toMatchObject({ description: 'Лодка', favorite: true });
    });

    it('describe answered after paging on does not touch the photo now shown', async () => {
      const store = await opened('a');
      const { held, release } = hold();
      api.describe.mockImplementationOnce(async (id, description) => {
        await held;
        api.words[id] = description;
        return api.answer(id);
      });
      void store.describe('a', 'Лодка');
      store.show('b');
      await settle();
      await release();
      expect(store.details()).toMatchObject({ id: 'b', description: null });
      store.show('a');
      await settle();
      expect(store.details()!.description).toBe('Лодка');
    });

    it('a refused description rejects and changes nothing', async () => {
      const store = await opened('a');
      api.describe.mockRejectedValueOnce({ status: 0 });
      await expect(store.describe('a', 'Лодка')).rejects.toEqual({ status: 0 });
      expect(store.details()!.description).toBeNull();
    });

    it('landing gives way to the next photo once a tag of the filter is gone', async () => {
      api.tagged.tags = { a: ['Дача'], b: ['Дача'], c: ['Дача'] };
      const store = await opened('b', { tag: ['Дача'] });
      expect(store.landing()).toBe('b');
      api.neighbors.mockClear();
      const { changes } = await change(['b'], ['Лето'], ['дача']);
      expect(store.landing()).toBe('c');
      expect([store.previousId(), store.nextId()]).toEqual(['a', 'c']);
      expect(api.neighbors).toHaveBeenCalled();
      const undone = TestBed.inject(TagEdits).undo(changes);
      await settle();
      expect(await undone).toBe(true);
      expect(store.landing()).toBe('b');
      api.neighbors.mockClear();
      await change(['b'], ['Море']);
      expect(api.neighbors).not.toHaveBeenCalled();
    });

    it('a video still being transcoded keeps the description and tags on the screen when it is asked again', async () => {
      const video = { status: 'processing' as const, url: null };
      const old = details('v', { kind: 'video', video: video as AssetDetails['video'] });
      api.overrides['v'] = () => Promise.resolve(old);
      const store = await opened('v');
      await change(['v'], ['Дача']);
      await store.describe('v', 'Лодка');
      // Asked for before either was saved.
      await vi.advanceTimersByTimeAsync(VIEWER_POLL_MS);
      expect(store.details()).toMatchObject({ tags: ['Дача'], description: 'Лодка' });
    });

    it('a photo on screen that turns out to be gone is missing', async () => {
      const store = await opened('b');
      api.tagged.gone.add('b');
      await change(['b'], ['Дача']);
      expect(store.status()).toBe('missing');
      expect(store.details()).toBeNull();
    });
  });

  describe('a turned photo', () => {
    const edits = {
      turn: 90,
      wanted: null,
      failed: false,
      pictureVersion: 1,
      width: 200,
      height: 300,
    } as const;
    const turned = { edits, width: 200, height: 300 };

    it('has another picture at once, and then what is known of its file', async () => {
      const store = setup();
      store.show('b');
      await settle();
      api.overrides['b'] = async () =>
        details('b', { ...turned, mime: 'image/png', size: 7, description: 'old' });
      TestBed.inject(PictureChanges).tell({ id: 'b', edits });
      expect(store.details()).toMatchObject(turned);
      await settle();
      expect(store.details()).toMatchObject({ ...turned, mime: 'image/png', size: 7 });
      // The rest is as it is on the screen: it may be newer than the answer.
      expect(store.details()?.description).toBeNull();
    });

    it('that is not on the screen is read anew when it is shown', async () => {
      const store = setup();
      store.show('b');
      await settle();
      api.overrides['c'] = async () => details('c', turned);
      TestBed.inject(PictureChanges).tell({ id: 'c', edits });
      store.show('c');
      await settle();
      expect(store.details()).toMatchObject(turned);
    });
  });
});
