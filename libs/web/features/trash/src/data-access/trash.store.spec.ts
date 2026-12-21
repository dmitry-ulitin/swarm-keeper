import { TestBed } from '@angular/core/testing';
import type { TrashPage } from '@swarm-keeper/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TrashApi } from './trash-api';
import { TrashStore } from './trash.store';
import { trashed } from './testing';

class FakeApi {
  pages: Record<string, TrashPage> = {
    first: {
      items: [
        trashed('a', '2026-12-15T12:00:00.000Z'),
        trashed('b', '2026-12-15T11:00:00.000Z'),
        trashed('c', '2026-12-02T12:00:00.000Z'),
      ],
      nextCursor: null,
    },
  };
  page = vi.fn(async (cursor?: string | null) => this.pages[cursor ?? 'first']!);
  restore = vi.fn(async (ids: string[]) => ({ restored: ids, alreadyLive: [] as string[] }));
  purge = vi.fn(async (ids: string[]) => ({ purged: ids }));
  empty = vi.fn(async () => ({ purged: 3 }));
}

describe('TrashStore', () => {
  let api: FakeApi;

  function setup() {
    TestBed.configureTestingModule({
      providers: [TrashStore, { provide: TrashApi, useValue: api }],
    });
    return TestBed.inject(TrashStore);
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    api = new FakeApi();
  });

  it('groups by deletion day newest first', async () => {
    const store = setup();
    await store.load();
    expect(store.status()).toBe('ready');
    expect(store.groups().map((g) => g.items.map((i) => i.id))).toEqual([['a', 'b'], ['c']]);
    expect(store.groups()[0]!.day).toBe(new Date('2026-12-15T12:00:00.000Z').toDateString());
  });

  it('pages with the cursor', async () => {
    api.pages['first']!.nextCursor = 'n';
    api.pages['n'] = { items: [trashed('d', '2026-11-30T12:00:00.000Z')], nextCursor: null };
    const store = setup();
    await store.load();
    await store.loadMore();
    expect(api.page).toHaveBeenLastCalledWith('n');
    expect(store.items().map((i) => i.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(store.nextCursor()).toBeNull();
  });

  it('restore removes the items from the trash', async () => {
    const store = setup();
    await store.load();
    store.toggle('a');
    store.toggle('c');
    const result = await store.restoreSelected();
    expect(api.restore).toHaveBeenCalledWith(['a', 'c']);
    expect(result).toEqual({ restored: 2, alreadyLive: 0 });
    expect(store.items().map((i) => i.id)).toEqual(['b']);
    expect(store.selected().size).toBe(0);
  });

  it('restore reports items already in the archive', async () => {
    api.restore.mockResolvedValueOnce({ restored: ['a'], alreadyLive: ['b'] });
    const store = setup();
    await store.load();
    store.toggle('a');
    store.toggle('b');
    expect(await store.restoreSelected()).toEqual({ restored: 1, alreadyLive: 1 });
    expect(store.items().map((i) => i.id)).toEqual(['c']);
  });

  it('purge deletes the selection for good', async () => {
    const store = setup();
    await store.load();
    store.toggle('b');
    expect(await store.purgeSelected()).toBe(1);
    expect(api.purge).toHaveBeenCalledWith(['b']);
    expect(store.items().map((i) => i.id)).toEqual(['a', 'c']);
  });

  it('empty clears everything', async () => {
    const store = setup();
    await store.load();
    store.toggle('a');
    expect(await store.empty()).toBe(3);
    expect(store.items()).toEqual([]);
    expect(store.selected().size).toBe(0);
    expect(store.nextCursor()).toBeNull();
  });

  it('emptying while a page loads leaves an empty trash, not an endless wait', async () => {
    api.pages['first']!.nextCursor = 'n';
    api.pages['n'] = { items: [trashed('d', '2026-11-30T12:00:00.000Z')], nextCursor: null };
    const store = setup();
    await store.load();
    const more = store.loadMore();
    await store.empty();
    await more;
    expect(store.items()).toEqual([]);
    expect(store.status()).toBe('ready');
  });

  it('reports a failed load', async () => {
    api.page.mockRejectedValueOnce(new Error('down'));
    const store = setup();
    await store.load();
    expect(store.status()).toBe('error');
  });
});
