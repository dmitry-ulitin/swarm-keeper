import { TestBed } from '@angular/core/testing';
import type { AlbumPage } from '@swarm-keeper/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlbumsApi } from './albums-api';
import { anAlbum, anAlbumItem as item } from './testing';
import { AlbumStore } from './album.store';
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
}

describe('AlbumStore', () => {
  let api: FakeAlbumsApi;
  let timeline: FakeTimelineApi;

  function setup() {
    TestBed.configureTestingModule({
      providers: [
        AlbumStore,
        { provide: AlbumsApi, useValue: api },
        { provide: TimelineApi, useValue: timeline },
      ],
    });
    return TestBed.inject(AlbumStore);
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    api = new FakeAlbumsApi();
    timeline = new FakeTimelineApi();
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
    expect(await store.setPhotoVisibility('private')).toEqual(['a']);
    expect(timeline.setVisibility).toHaveBeenLastCalledWith(['a'], 'private');
    store.clearSelection();
    expect(await store.setPhotoVisibility('family', ['a'])).toEqual(['a']);
    expect(timeline.setVisibility).toHaveBeenLastCalledWith(['a'], 'family');
    expect(store.items().find((i) => i.id === 'a')?.visibility).toBe('family');
  });

  it('follows a visibility change made in the viewer', async () => {
    const store = setup();
    await store.open('x');
    store.patchVisibility(['b'], 'private');
    expect(store.items().map((i) => i.visibility)).toEqual(['family', 'private']);
    expect(api.get).toHaveBeenCalledTimes(2);
  });
});
