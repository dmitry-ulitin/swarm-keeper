import { TestBed } from '@angular/core/testing';
import type { AlbumPage } from '@swarm-keeper/api-client';
import { PictureChanges, TagsApi } from '@swarm-keeper/web-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlbumsApi } from './albums-api';
import { PlaceEdits } from './place-edits';
import { PlacesApi } from './places-api';
import { TagEdits } from './tag-edits';
import { FakePlacesApi, FakeTagsApi, anAlbum, anAlbumItem as item } from './testing';
import { AlbumStore } from './album.store';
import { FavoriteMarks } from './favorite-marks';
import { TimelineApi } from './timeline-api';

class FakeAlbumsApi {
  pages: Record<string, AlbumPage> = {
    first: { items: [item('a'), item('b')], nextCursor: 'c1' },
    c1: { items: [item('c')], nextCursor: null },
  };
  get = vi.fn(async (id: string) => anAlbum(id, { count: 3 }));
  page = vi.fn(async (_id: string, cursor?: string | null) => this.pages[cursor ?? 'first']!);
  update = vi.fn(async (id: string, patch: object) => anAlbum(id, patch));
  remove = vi.fn(async () => undefined);
  removeAssets = vi.fn(async (_id: string, ids: string[]) => ({ removed: ids }));
}

class FakeTimelineApi {
  deleteAssets = vi.fn(async (ids: string[]) => ({ deleted: ids }));
  restoreAssets = vi.fn(async (ids: string[]) => ({ restored: ids, alreadyLive: [] }));
  setVisibility = vi.fn(async (ids: string[]) => ({ changed: ids }));
  setFavorite = vi.fn<(ids: string[], favorite: boolean) => Promise<{ changed: string[] }>>(
    async (ids) => ({ changed: ids }),
  );
}

describe('AlbumStore', () => {
  let api: FakeAlbumsApi;
  let timeline: FakeTimelineApi;
  let tags: FakeTagsApi;
  let places: FakePlacesApi;

  function setup() {
    TestBed.configureTestingModule({
      providers: [
        AlbumStore,
        { provide: AlbumsApi, useValue: api },
        { provide: TimelineApi, useValue: timeline },
        { provide: TagsApi, useValue: tags },
        { provide: PlacesApi, useValue: places },
      ],
    });
    return TestBed.inject(AlbumStore);
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    api = new FakeAlbumsApi();
    timeline = new FakeTimelineApi();
    tags = new FakeTagsApi();
    places = new FakePlacesApi();
  });

  it('opens an album and pages until the last page', async () => {
    const store = setup();
    await store.open('x');
    expect(store.status()).toBe('ready');
    expect(store.album()?.id).toBe('x');
    expect(store.items().map((i) => i.id)).toEqual(['a', 'b']);
    await store.loadMore();
    expect(store.items().map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(store.done()).toBe(true);
    await store.loadMore();
    expect(api.page).toHaveBeenCalledTimes(2);
  });

  describe('favorites', () => {
    const stars = (store: { items(): { id: string; favorite: boolean }[] }) =>
      store.items().flatMap((i) => (i.favorite ? [i.id] : []));

    it('a star shows on the tile at once, and goes back when refused', async () => {
      const store = setup();
      await store.open('x');
      timeline.setFavorite.mockRejectedValueOnce(new Error('offline'));
      const marking = TestBed.inject(FavoriteMarks).set(['a'], true);
      expect(stars(store)).toEqual(['a']);
      await expect(marking).rejects.toThrow('offline');
      expect(stars(store)).toEqual([]);
    });

    it('pages read while the mark is on its way show the star', async () => {
      const store = setup();
      let save!: () => void;
      timeline.setFavorite.mockImplementationOnce(
        (ids) => new Promise((resolve) => (save = () => resolve({ changed: ids }))),
      );
      const marking = TestBed.inject(FavoriteMarks).set(['a', 'c'], true);
      await store.open('x');
      await store.loadMore();
      expect(stars(store)).toEqual(['a', 'c']);
      save();
      await marking;
      expect(stars(store)).toEqual(['a', 'c']);
    });

    it('starSelected sends what differs; after a failure that stays selected', async () => {
      api.pages['first'] = { items: [item('a', { favorite: true }), item('b')], nextCursor: null };
      const store = setup();
      await store.open('x');
      store.toggle('a');
      expect(store.allFavoriteSelection()).toBe(true);
      store.toggle('b');
      expect(store.allFavoriteSelection()).toBe(false);
      timeline.setFavorite.mockRejectedValueOnce(new Error('offline'));
      await expect(store.starSelected(true)).rejects.toThrow('offline');
      expect([...store.selected()]).toEqual(['b']);
      expect(await store.starSelected(true)).toEqual(['b']);
      expect(timeline.setFavorite.mock.calls.map(([ids]) => ids)).toEqual([['b'], ['b']]);
      expect(store.selectedCount()).toBe(0);
      expect(stars(store)).toEqual(['a', 'b']);
    });

    it('a photo that is gone leaves the album; one of another page changes nothing', async () => {
      const store = setup();
      await store.open('x');
      api.get.mockClear();
      const gone = (id: string) => ({ error: { code: 'NOT_FOUND', params: { id } } });
      timeline.setFavorite.mockRejectedValueOnce(gone('elsewhere'));
      await TestBed.inject(FavoriteMarks).set(['elsewhere'], true);
      expect(api.get).not.toHaveBeenCalled();
      timeline.setFavorite.mockRejectedValueOnce(gone('a'));
      await TestBed.inject(FavoriteMarks).set(['a'], true);
      expect(store.items().map((i) => i.id)).toEqual(['b']);
      expect(api.get).toHaveBeenCalledTimes(1);
    });
  });

  it('a photo gone while tags are changed leaves the album; tags themselves change nothing here', async () => {
    const store = setup();
    await store.open('x');
    const before = store.items();
    await TestBed.inject(TagEdits).change(['a'], { add: ['Дача'], remove: [] });
    expect(store.items()).toBe(before);
    tags.gone.add('b').add('elsewhere');
    api.get.mockClear();
    await TestBed.inject(TagEdits).change(['elsewhere'], { add: ['Лето'], remove: [] });
    expect(api.get).not.toHaveBeenCalled();
    await TestBed.inject(TagEdits).change(['a', 'b'], { add: ['Лето'], remove: [] });
    expect(store.items().map((i) => i.id)).toEqual(['a']);
    expect(api.get).toHaveBeenCalledOnce();
  });

  it('a photo gone while places are given leaves the album', async () => {
    const store = setup();
    await store.open('x');
    places.gone.add('b');
    await TestBed.inject(PlaceEdits).change(['a', 'b'], { latitude: 1, longitude: 2 }, false);
    expect(store.items().map((i) => i.id)).toEqual(['a']);
  });

  it('unselect lets go of those and keeps the rest', async () => {
    const store = setup();
    await store.open('x');
    store.toggle('a');
    store.toggle('b');
    store.unselect(['a', 'elsewhere']);
    expect([...store.selected()]).toEqual(['b']);
  });

  it('a page that loads after a failed one clears the error', async () => {
    const store = setup();
    await store.open('x');
    api.page.mockRejectedValueOnce(new Error('offline'));
    await store.loadMore();
    expect(store.status()).toBe('error');
    await store.loadMore();
    expect(store.status()).toBe('ready');
    expect(store.items().map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });

  it('an album the caller cannot see is missing', async () => {
    api.get.mockRejectedValueOnce({ status: 404, error: { code: 'ALBUM_NOT_FOUND', params: {} } });
    const store = setup();
    await store.open('gone');
    expect(store.status()).toBe('missing');
  });

  it('offers Remove only when every selected item may be removed', async () => {
    api.pages['first'] = { items: [item('a'), item('b', { canRemove: false })], nextCursor: null };
    const store = setup();
    await store.open('x');
    store.toggle('a');
    expect(store.canRemoveSelection()).toBe(true);
    store.toggle('b');
    expect(store.canRemoveSelection()).toBe(false);
    store.clearSelection();
    expect(store.canRemoveSelection()).toBe(false);
  });

  it('removes a large selection in requests of 500 and drops the tiles', async () => {
    const many = Array.from({ length: 600 }, (_, i) => item(`i${i}`));
    api.pages['first'] = { items: many, nextCursor: null };
    const store = setup();
    await store.open('x');
    for (const m of many) store.toggle(m.id);
    const removed = await store.removeSelected();
    expect(removed).toHaveLength(600);
    expect(api.removeAssets.mock.calls.map((c) => c[1].length)).toEqual([500, 100]);
    expect(store.items()).toEqual([]);
    expect(store.selectedCount()).toBe(0);
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('switching to family sends share, and the header follows', async () => {
    const store = setup();
    await store.open('x');
    await store.setVisibility('family', true);
    expect(api.update).toHaveBeenCalledWith('x', { visibility: 'family', share: true });
    expect(store.album()?.visibility).toBe('family');
  });

  it('a refused change rethrows and leaves the header alone', async () => {
    const store = setup();
    await store.open('x');
    api.update.mockRejectedValueOnce({
      status: 409,
      error: { code: 'ALBUM_HAS_OTHERS_PHOTOS', params: {} },
    });
    await expect(store.setVisibility('private', false)).rejects.toMatchObject({ status: 409 });
    expect(store.album()?.visibility).toBe('family');
  });

  it('renames, sets the cover, deletes', async () => {
    const store = setup();
    await store.open('x');
    await store.rename('New');
    expect(api.update).toHaveBeenCalledWith('x', { title: 'New' });
    expect(store.album()?.title).toBe('New');
    await store.setCover('b');
    expect(api.update).toHaveBeenCalledWith('x', { coverAssetId: 'b' });
    await store.deleteAlbum();
    expect(api.remove).toHaveBeenCalledWith('x');
  });

  it('moves the selection to the trash and drops it', async () => {
    const store = setup();
    await store.open('x');
    store.toggle('a');
    await store.deleteSelected();
    expect(timeline.deleteAssets).toHaveBeenCalledWith(['a']);
    expect(store.items().map((i) => i.id)).toEqual(['b']);
  });

  it('changes who sees the selection, or the ids given (for Undo), and the tiles follow', async () => {
    const store = setup();
    await store.open('x');
    store.toggle('a');
    await store.setVisibility('private', false);
    expect(await store.setPhotoVisibility('private')).toEqual(['a']);
    expect(timeline.setVisibility).toHaveBeenLastCalledWith(['a'], 'private', false);
    expect(store.items().map((i) => i.visibility)).toEqual(['private', 'family']);
    store.clearSelection();
    expect(await store.setPhotoVisibility('family', ['a'])).toEqual(['a']);
    expect(timeline.setVisibility).toHaveBeenLastCalledWith(['a'], 'family', false);
    expect(store.items().find((i) => i.id === 'a')?.visibility).toBe('family');
  });

  it('follows a visibility change made in the viewer', async () => {
    const store = setup();
    await store.open('x');
    store.patchVisibility(['b'], 'family');
    expect(store.items().map((i) => i.visibility)).toEqual(['family', 'family']);
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('photos made private leave a family album, here and from the viewer', async () => {
    const store = setup();
    await store.open('x');
    store.toggle('a');
    expect(await store.setPhotoVisibility('private', ['a'], true)).toEqual(['a']);
    expect(timeline.setVisibility).toHaveBeenLastCalledWith(['a'], 'private', true);
    expect(store.items().map((i) => i.id)).toEqual(['b']);
    expect(store.selectedCount()).toBe(0);
    store.patchVisibility(['b'], 'private');
    expect(store.items()).toEqual([]);
  });

  describe('ranges and Select all', () => {
    const picked = (store: { selected(): ReadonlySet<string> }) => new Set(store.selected());

    /** Holds the next page back; call the result to let it through, or fail it. */
    function hold(): (fail?: boolean) => void {
      let settle!: (fail?: boolean) => void;
      const page = api.page.getMockImplementation()!;
      api.page.mockImplementationOnce(
        (id, cursor) =>
          new Promise((resolve, reject) => {
            settle = (fail) =>
              fail ? reject(new Error('offline')) : page(id, cursor).then(resolve, reject);
          }),
      );
      return (fail) => settle(fail);
    }

    beforeEach(() => {
      api.pages = {
        first: { items: [item('a'), item('b')], nextCursor: 'c1' },
        c1: { items: [item('c')], nextCursor: 'c2' },
        c2: { items: [item('d')], nextCursor: null },
      };
    });

    it('selectAll loads the remaining pages, then selects everything', async () => {
      const store = setup();
      await store.open('x');
      store.toggle('b');
      const done = store.selectAll();
      expect(store.gathering()).toBe(true);
      expect(picked(store)).toEqual(new Set(['b']));
      expect(await done).toBe('done');
      expect(picked(store)).toEqual(new Set(['a', 'b', 'c', 'd']));
      expect(store.allSelected()).toBe(true);
      expect(store.gathering()).toBe(false);
    });

    it('selectAll waits for a page already loading instead of asking twice', async () => {
      const store = setup();
      await store.open('x');
      const release = hold();
      void store.loadMore();
      const done = store.selectAll();
      release();
      expect(await done).toBe('done');
      expect(api.page.mock.calls.map((call) => call[1])).toEqual([undefined, 'c1', 'c2']);
      expect(store.selectedCount()).toBe(4);
    });

    it('selectAll fails when a page fails, and leaves the selection', async () => {
      const store = setup();
      await store.open('x');
      store.toggle('b');
      const release = hold();
      const done = store.selectAll();
      release(true);
      expect(await done).toBe('failed');
      expect(picked(store)).toEqual(new Set(['b']));
      expect(store.gathering()).toBe(false);
      expect(await store.selectAll()).toBe('done');
      expect(store.selectedCount()).toBe(4);
    });

    it.each(['stopGathering', 'clearSelection'] as const)(
      '%s stops at the page being read',
      async (stop) => {
        const store = setup();
        await store.open('x');
        store.toggle('b');
        const release = hold();
        const done = store.selectAll();
        store[stop]();
        expect(await done).toBe('cancelled');
        release();
        await new Promise((resolve) => setTimeout(resolve));
        expect(api.page).toHaveBeenCalledTimes(2);
        expect(store.selectedCount()).toBe(stop === 'clearSelection' ? 0 : 1);
        expect(store.gathering()).toBe(false);
      },
    );

    it('opening another album ends gathering', async () => {
      const store = setup();
      await store.open('x');
      const release = hold();
      const done = store.selectAll();
      const opened = store.open('y');
      expect(await done).toBe('cancelled');
      release();
      await opened;
      expect(store.selectedCount()).toBe(0);
      expect(store.gathering()).toBe(false);
      expect(store.items().map((i) => i.id)).toEqual(['a', 'b']);
    });

    it('selectTo selects between two loaded photos in either direction', async () => {
      const store = setup();
      await store.open('x');
      await store.loadMore();
      store.toggle('c');
      expect(await store.selectTo('a')).toBe('done');
      expect(picked(store)).toEqual(new Set(['a', 'b', 'c']));
      store.clearSelection();
      store.toggle('a');
      await store.selectTo('b');
      expect(picked(store)).toEqual(new Set(['a', 'b']));
      await store.drop(['b']);
      await store.selectTo('c');
      expect(picked(store)).toEqual(new Set(['a', 'c']));
    });

    it('a stretch follows the focus there and back', async () => {
      const store = setup();
      await store.open('x');
      await store.loadMore();
      store.stretch('a', 'b', true);
      store.stretch('a', 'c', false);
      store.stretch('a', 'b', false);
      expect(picked(store)).toEqual(new Set(['a', 'b']));
    });
  });

  it('a turned photo changes in place, and stays selected', async () => {
    const store = setup();
    await store.open('x');
    const [first, second] = store.items();
    store.toggle('a');
    const edits = {
      turn: 90,
      wanted: null,
      failed: false,
      pictureVersion: 1,
      width: 200,
      height: 300,
    } as const;
    TestBed.inject(PictureChanges).tell({ id: 'a', edits });
    expect(store.items()[0]).toEqual({ ...first, pictureVersion: 1, width: 200, height: 300 });
    expect(store.items()[1]).toBe(second);
    expect(store.selected()).toEqual(new Set(['a']));
  });
});
