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

  describe('ranges and whole days', () => {
    const picked = (store: { selected(): ReadonlySet<string> }) => new Set(store.selected());
    /** Lets a page be answered by hand. */
    function hold(): (fail?: boolean) => void {
      let settle!: (fail?: boolean) => void;
      api.page.mockImplementationOnce(
        (cursor) =>
          new Promise((resolve, reject) => {
            settle = (fail) => (fail ? reject(new Error('offline')) : resolve(api.pages[cursor!]!));
          }),
      );
      return (fail) => settle(fail);
    }

    /** December 2 goes on over two more pages; the last one starts another day. */
    beforeEach(() => {
      api.pages['first']!.nextCursor = 'n1';
      api.pages['n1'] = { items: [trashed('d', '2026-12-02T11:00:00.000Z')], nextCursor: 'n2' };
      api.pages['n2'] = {
        items: [trashed('e', '2026-12-02T10:00:00.000Z'), trashed('f', '2026-11-20T12:00:00.000Z')],
        nextCursor: 'n3',
      };
    });
    const DAY = new Date('2026-12-02T12:00:00.000Z').toDateString();
    const FULL = new Date('2026-12-15T12:00:00.000Z').toDateString();

    async function loaded() {
      const store = setup();
      await store.load();
      return store;
    }

    it('a day is complete once a later one follows, or no pages are left', async () => {
      const store = await loaded();
      expect(store.groups().map((group) => group.complete)).toEqual([true, false]);
      api.pages['n1']!.nextCursor = null;
      await store.loadMore();
      expect(store.groups().map((group) => group.complete)).toEqual([true, true]);
    });

    it('toggleDay loads until the day is complete, then selects exactly that day', async () => {
      const store = await loaded();
      store.toggle('a');
      const done = store.toggleDay(DAY);
      expect(store.gathering()).toBe(true);
      expect(picked(store)).toEqual(new Set(['a']));
      expect(await done).toBe('done');
      expect(picked(store)).toEqual(new Set(['a', 'c', 'd', 'e']));
      expect(store.gathering()).toBe(false);
      expect(api.page).toHaveBeenCalledTimes(3);
    });

    it('toggleDay on a wholly selected day takes it out', async () => {
      const store = await loaded();
      store.toggle('c');
      expect(await store.toggleDay(FULL)).toBe('done');
      expect(picked(store)).toEqual(new Set(['a', 'b', 'c']));
      await store.toggleDay(FULL);
      expect(picked(store)).toEqual(new Set(['c']));
      expect(api.page).toHaveBeenCalledTimes(1);
    });

    it('waits for a page already loading instead of asking twice', async () => {
      const store = await loaded();
      const release = hold();
      void store.loadMore();
      const done = store.toggleDay(DAY);
      release();
      expect(await done).toBe('done');
      expect(api.page.mock.calls.map((call) => call[0])).toEqual([null, 'n1', 'n2']);
    });

    it('a failed page leaves the selection, and a second try works', async () => {
      const store = await loaded();
      store.toggle('a');
      const release = hold();
      const done = store.toggleDay(DAY);
      release(true);
      expect(await done).toBe('failed');
      expect(picked(store)).toEqual(new Set(['a']));
      expect(store.gathering()).toBe(false);
      expect(await store.toggleDay(DAY)).toBe('done');
    });

    it('stopGathering leaves the selection and reads no further', async () => {
      const store = await loaded();
      store.toggle('a');
      const release = hold();
      const done = store.toggleDay(DAY);
      store.stopGathering();
      expect(await done).toBe('cancelled');
      release();
      await new Promise((resolve) => setTimeout(resolve));
      expect(picked(store)).toEqual(new Set(['a']));
      expect(api.page).toHaveBeenCalledTimes(2);
    });

    it('selectTo selects between two photos across days', async () => {
      const store = await loaded();
      store.toggle('c');
      expect(await store.selectTo('a')).toBe('done');
      expect(picked(store)).toEqual(new Set(['a', 'b', 'c']));
    });

    it('after the photo selected last was restored, a range is one photo', async () => {
      const store = await loaded();
      store.toggle('a');
      await store.restoreSelected();
      await store.selectTo('c');
      expect(picked(store)).toEqual(new Set(['c']));
    });

    it('a stretch follows the focus there and back', async () => {
      const store = await loaded();
      store.stretch('a', 'b', true);
      store.stretch('a', 'c', false);
      store.stretch('a', 'b', false);
      expect(picked(store)).toEqual(new Set(['a', 'b']));
    });

    it('emptying the trash ends gathering and the selection', async () => {
      const store = await loaded();
      store.toggle('a');
      const release = hold();
      const done = store.toggleDay(DAY);
      await store.empty();
      expect(await done).toBe('cancelled');
      release();
      await new Promise((resolve) => setTimeout(resolve));
      expect(store.items()).toEqual([]);
      expect(store.selectedCount()).toBe(0);
      expect(store.gathering()).toBe(false);
      expect(store.status()).toBe('ready');
    });
  });
});
