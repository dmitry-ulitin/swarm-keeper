import { TestBed } from '@angular/core/testing';
import type { TimelineItem, TimelinePage, TimelineSummary } from '@swarm-keeper/api-client';
import { UploadHub } from '@swarm-keeper/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelineApi } from './timeline-api';
import { TimelineStore } from './timeline.store';

const tile = (id: string, sortAt: string, change: Partial<TimelineItem> = {}): TimelineItem => ({
  id,
  kind: 'photo',
  status: 'ready',
  width: 300,
  height: 200,
  durationMs: null,
  takenAt: null,
  sortAt,
  originalName: `${id}.jpg`,
  canDelete: true,
  visibility: 'family',
  canChangeVisibility: true,
  ...change,
});

class FakeApi {
  pages: Record<string, TimelinePage> = {
    first: {
      items: [tile('a', '2024-03-02T10:00:00.000'), tile('b', '2024-03-01T10:00:00.000')],
      nextCursor: 'c1',
    },
    c1: { items: [tile('c', '2023-12-24T10:00:00.000')], nextCursor: null },
  };
  summaryValue: TimelineSummary = {
    months: [
      { month: '2024-03', photos: 2, videos: 0, ratio: 2 },
      { month: '2023-12', photos: 1, videos: 0, ratio: 1 },
    ],
  };
  page = vi.fn(async (cursor?: string | null) => this.pages[cursor ?? 'first']!);
  summary = vi.fn(async () => this.summaryValue);
  asset = vi.fn(async (id: string) => tile(id, '2024-03-02T10:00:00.000', { status: 'ready' }));
  deleteAssets = vi.fn(async (ids: string[]) => ({ deleted: ids }));
  restoreAssets = vi.fn(async (ids: string[]) => ({ restored: ids, alreadyLive: [] }));
  setKind = vi.fn<(ids: string[], kind: 'photo' | 'document') => Promise<{ changed: string[] }>>(
    async (ids) => ({ changed: ids }),
  );
  /** The server leaves alone what is already at the asked visibility. */
  setVisibility = vi.fn<
    (ids: string[], visibility: 'private' | 'family') => Promise<{ changed: string[] }>
  >(async (ids) => ({ changed: ids.filter((id) => id !== 'already') }));
}

async function settle() {
  for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

describe('TimelineStore', () => {
  let api: FakeApi;

  function setup() {
    TestBed.configureTestingModule({
      providers: [TimelineStore, { provide: TimelineApi, useValue: api }],
    });
    return { store: TestBed.inject(TimelineStore), hub: TestBed.inject(UploadHub) };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.resetTestingModule();
    api = new FakeApi();
  });
  afterEach(() => vi.useRealTimers());

  it('loads the summary and first page, then appends the next page with the cursor', async () => {
    const { store } = setup();
    await store.load();
    expect(store.items().map((i) => i.id)).toEqual(['a', 'b']);
    expect(store.months()).toHaveLength(2);
    expect(store.done()).toBe(false);
    await store.loadMore();
    expect(api.page).toHaveBeenLastCalledWith('c1');
    expect(store.items().map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(store.done()).toBe(true);
    await store.loadMore();
    expect(api.page).toHaveBeenCalledTimes(2);
  });

  it('groups items by the year-month of sortAt', async () => {
    const { store } = setup();
    await store.load();
    await store.loadMore();
    expect(store.groups().map((g) => [g.month, g.items.map((i) => i.id)])).toEqual([
      ['2024-03', ['a', 'b']],
      ['2023-12', ['c']],
    ]);
  });

  it('reports a failed load', async () => {
    api.page.mockRejectedValueOnce(new Error('offline'));
    const { store } = setup();
    await store.load();
    expect(store.error()).toBe(true);
    expect(store.loading()).toBe(false);
  });

  it('a failed page keeps the tiles, and the next one that loads clears the error', async () => {
    const { store } = setup();
    await store.load();
    const shown = store.items();
    api.page.mockRejectedValueOnce(new Error('offline'));
    await store.loadMore();
    expect(store.error()).toBe(true);
    // The very same array: a new one would ask for the page again at once.
    expect(store.items()).toBe(shown);
    await store.loadMore();
    expect(store.error()).toBe(false);
    expect(store.items().map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('a reload reads as far down as was shown', async () => {
    const { store } = setup();
    await store.load();
    await store.loadMore();
    api.pages['first'] = {
      items: [tile('new', '2024-03-03T10:00:00.000'), ...api.pages['first']!.items],
      nextCursor: 'c1',
    };
    api.pages['c1'] = { ...api.pages['c1']!, nextCursor: 'c2' };
    api.pages['c2'] = { items: [tile('old', '2020-01-01T10:00:00.000')], nextCursor: null };
    await store.load();
    expect(store.items().map((item) => item.id)).toEqual(['new', 'a', 'b']);
    await store.loadMore();
    await store.load();
    expect(store.items().map((item) => item.id)).toEqual(['new', 'a', 'b', 'c']);
    expect(store.nextCursor()).toBe('c2');
    expect(store.done()).toBe(false);
  });

  it('a poll that finds nothing new leaves the tiles alone', async () => {
    const busy = tile('p', '2024-03-02T10:00:00.000', { status: 'processing' });
    api.pages['first'] = { items: [busy], nextCursor: 'c1' };
    api.asset.mockImplementation(async () => ({ ...busy }));
    const { store } = setup();
    await store.load();
    const shown = store.items();
    await store.pollProcessing();
    expect(store.items()).toBe(shown);
    api.asset.mockRejectedValue(new Error('offline'));
    await store.pollProcessing();
    expect(store.items()).toBe(shown);
  });

  it('polls at most 20 processing items every 5 s and replaces them when ready', async () => {
    api.pages['first'] = {
      items: Array.from({ length: 25 }, (_, i) =>
        tile(`p${i}`, '2024-03-02T10:00:00.000', {
          status: 'processing',
          width: null,
          height: null,
        }),
      ),
      nextCursor: null,
    };
    const { store } = setup();
    await store.load();
    TestBed.tick();
    expect(store.processingIds()).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(4999);
    expect(api.asset).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(api.asset).toHaveBeenCalledTimes(20);
    expect(store.items().filter((i) => i.status === 'ready')).toHaveLength(20);
    expect(store.items()[0]!.width).toBe(300);
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(api.asset).toHaveBeenCalledTimes(25);
  });

  it('moves a processed item to where its new date puts it, and re-reads the month counts', async () => {
    // Uploaded today: until its EXIF is read it sorts by the upload, at the top.
    api.pages['first'] = {
      items: [
        tile('new', '2026-12-16T08:49:00.000', { status: 'processing' }),
        tile('a', '2024-03-02T10:00:00.000'),
        tile('b', '2024-03-01T10:00:00.000'),
      ],
      nextCursor: 'c1',
    };
    api.asset.mockImplementation(async (id: string) => tile(id, '2024-03-01T12:00:00.000'));
    const { store } = setup();
    await store.load();
    api.summary.mockClear();
    await store.pollProcessing();
    expect(store.items().map((i) => i.id)).toEqual(['a', 'new', 'b']);
    expect(store.groups().map((g) => g.month)).toEqual(['2024-03']);
    expect(api.summary).toHaveBeenCalledTimes(1);
  });

  it('leaves a processed item that moved past the loaded pages to the page that holds it', async () => {
    api.pages['first'] = {
      items: [
        tile('new', '2026-12-16T08:49:00.000', { status: 'processing' }),
        tile('a', '2024-03-02T10:00:00.000'),
      ],
      nextCursor: 'c1',
    };
    api.pages['c1'] = {
      items: [tile('new', '2023-12-25T10:00:00.000'), tile('c', '2023-12-24T10:00:00.000')],
      nextCursor: null,
    };
    api.asset.mockImplementation(async (id: string) => tile(id, '2023-12-25T10:00:00.000'));
    const { store } = setup();
    await store.load();
    await store.pollProcessing();
    expect(store.items().map((i) => i.id)).toEqual(['a']);
    await store.loadMore();
    expect(store.items().map((i) => i.id)).toEqual(['a', 'new', 'c']);
  });

  it('a page never repeats an item already shown higher up', async () => {
    // Processed on the server before the poll saw it: the next page holds it at its new place.
    api.pages['first'] = {
      items: [
        tile('new', '2026-12-16T08:49:00.000', { status: 'processing' }),
        tile('a', '2024-03-02T10:00:00.000'),
      ],
      nextCursor: 'c1',
    };
    api.pages['c1'] = {
      items: [tile('new', '2023-12-25T10:00:00.000'), tile('c', '2023-12-24T10:00:00.000')],
      nextCursor: null,
    };
    const { store } = setup();
    await store.load();
    await store.loadMore();
    expect(store.items().map((i) => i.id)).toEqual(['a', 'new', 'c']);
    expect(store.items()[1]!.status).toBe('ready');
  });

  it('refreshes at most once per 2 s when UploadHub.changed bumps repeatedly', async () => {
    const { store, hub } = setup();
    await store.load();
    TestBed.tick();
    expect(api.page).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i++) {
      hub.notifyChanged();
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(100);
    }
    await settle();
    expect(api.page).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(api.page).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(api.page).toHaveBeenCalledTimes(3);
  });
  it('drops a page that was loading when the timeline reloaded from the top', async () => {
    let releaseMore!: () => void;
    const { store } = setup();
    await store.load();
    api.page.mockImplementationOnce(
      (cursor) =>
        new Promise((resolve) => (releaseMore = () => resolve(api.pages[cursor ?? 'first']!))),
    );
    const more = store.loadMore();
    const reload = store.load();
    await reload;
    expect(store.loading()).toBe(false);
    releaseMore();
    await more;
    expect(store.items().map((i) => i.id)).toEqual(['a', 'b']);
    expect(store.done()).toBe(false);
    await store.loadMore();
    expect(store.items().map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps loading set while a reload is in flight, so no page loads with a stale cursor', async () => {
    let releaseFirst!: () => void;
    const { store } = setup();
    await store.load();
    api.page.mockImplementationOnce(
      () => new Promise((resolve) => (releaseFirst = () => resolve(api.pages['first']!))),
    );
    const reload = store.load();
    expect(store.loading()).toBe(true);
    await store.loadMore();
    expect(api.page).toHaveBeenCalledTimes(2);
    releaseFirst();
    await reload;
  });

  describe('visibility', () => {
    it('setVisibility sends the ids, patches the changed items and returns them', async () => {
      api.pages['first'] = {
        items: [
          tile('a', '2024-03-02T10:00:00.000', { visibility: 'private' }),
          tile('already', '2024-03-01T10:00:00.000', { visibility: 'family' }),
        ],
        nextCursor: null,
      };
      const { store } = setup();
      await store.load();
      const changed = await store.setVisibility(['a', 'already', 'not-loaded'], 'family');
      expect(api.setVisibility).toHaveBeenCalledWith(['a', 'already', 'not-loaded'], 'family');
      expect(changed).toEqual(['a', 'not-loaded']);
      expect(store.items().map((i) => i.visibility)).toEqual(['family', 'family']);
    });

    it('setVisibility sends over 500 ids in chunks', async () => {
      const { store } = setup();
      await store.load();
      const ids = Array.from({ length: 501 }, (_, i) => `id${i}`);
      expect(await store.setVisibility(ids, 'private')).toHaveLength(501);
      expect(api.setVisibility).toHaveBeenCalledTimes(2);
      expect(api.setVisibility.mock.calls[1]![0]).toEqual(['id500']);
    });

    it('selectionVisibility tells what the selection allows', async () => {
      api.pages['first'] = {
        items: [
          tile('mine-private', '2024-03-03T10:00:00.000', { visibility: 'private' }),
          tile('mine-family', '2024-03-02T10:00:00.000', { visibility: 'family' }),
          tile('theirs', '2024-03-01T10:00:00.000', { canChangeVisibility: false }),
        ],
        nextCursor: null,
      };
      const { store } = setup();
      await store.load();
      expect(store.selectionVisibility().canChange).toBe(false);
      store.toggle('mine-private');
      expect(store.selectionVisibility()).toEqual({
        canChange: true,
        anyPrivate: true,
        anyFamily: false,
      });
      store.toggle('mine-family');
      expect(store.selectionVisibility()).toEqual({
        canChange: true,
        anyPrivate: true,
        anyFamily: true,
      });
      store.toggle('theirs');
      expect(store.selectionVisibility().canChange).toBe(false);
    });
  });

  describe('selection', () => {
    it('toggle and clear selection', async () => {
      const { store } = setup();
      await store.load();
      store.toggle('a');
      store.toggle('b');
      expect([...store.selected()]).toEqual(['a', 'b']);
      expect(store.selectedCount()).toBe(2);
      store.toggle('a');
      expect([...store.selected()]).toEqual(['b']);
      store.clearSelection();
      expect(store.selectedCount()).toBe(0);
    });

    it('the selection survives loading more pages', async () => {
      const { store } = setup();
      await store.load();
      store.toggle('a');
      await store.loadMore();
      expect([...store.selected()]).toEqual(['a']);
      store.toggle('c');
      expect(store.selectedCount()).toBe(2);
    });

    it('canDeleteSelection is false when any selected item cannot be deleted', async () => {
      api.pages['first']!.items[1] = tile('b', '2024-03-01T10:00:00.000', { canDelete: false });
      const { store } = setup();
      await store.load();
      expect(store.canDeleteSelection()).toBe(false);
      store.toggle('a');
      expect(store.canDeleteSelection()).toBe(true);
      store.toggle('b');
      expect(store.canDeleteSelection()).toBe(false);
    });

    it('deleteSelected removes the tiles and drops an emptied month', async () => {
      const { store } = setup();
      await store.load();
      await store.loadMore();
      store.toggle('c');
      store.toggle('b');
      api.summaryValue = { months: [{ month: '2024-03', photos: 1, videos: 0, ratio: 1 }] };
      const ids = await store.deleteSelected();
      expect(ids.sort()).toEqual(['b', 'c']);
      expect(api.deleteAssets).toHaveBeenCalledWith(['c', 'b']);
      expect(store.items().map((i) => i.id)).toEqual(['a']);
      expect(store.groups().map((g) => g.month)).toEqual(['2024-03']);
      expect(store.months()).toEqual([{ month: '2024-03', photos: 1, videos: 0, ratio: 1 }]);
      expect(store.selectedCount()).toBe(0);
    });

    it('a selection over 500 is sent in chunks', async () => {
      const many = Array.from({ length: 501 }, (_, n) => tile(`id${n}`, '2024-03-02T10:00:00.000'));
      api.pages = { first: { items: many, nextCursor: null } };
      const { store } = setup();
      await store.load();
      for (const item of many) store.toggle(item.id);
      await store.deleteSelected();
      expect(api.deleteAssets.mock.calls.map(([ids]) => ids.length)).toEqual([500, 1]);
      expect(store.items()).toEqual([]);
    });

    it('restore calls restore in chunks and reloads from the top', async () => {
      const { store } = setup();
      await store.load();
      api.page.mockClear();
      await store.restore(['a', 'b']);
      expect(api.restoreAssets).toHaveBeenCalledWith(['a', 'b']);
      expect(api.page).toHaveBeenCalledWith(null);
    });
  });

  describe('make a document', () => {
    it('is offered only when every selected item is the caller’s own photo', async () => {
      api.pages = {
        first: {
          items: [
            tile('a', '2024-03-02T10:00:00.000'),
            tile('v', '2024-03-02T09:00:00.000', { kind: 'video' }),
            tile('o', '2024-03-02T08:00:00.000', { canChangeVisibility: false }),
          ],
          nextCursor: null,
        },
      };
      const { store } = setup();
      await store.load();
      expect(store.canMakeDocumentSelection()).toBe(false);
      store.toggle('a');
      expect(store.canMakeDocumentSelection()).toBe(true);
      store.toggle('v');
      expect(store.canMakeDocumentSelection()).toBe(false);
      store.toggle('v');
      store.toggle('o');
      expect(store.canMakeDocumentSelection()).toBe(false);
    });

    it('makeDocuments takes the tiles away and re-reads the months; undoDocuments brings them back', async () => {
      const { store } = setup();
      await store.load();
      store.toggle('a');
      api.summaryValue = { months: [{ month: '2024-03', photos: 1, videos: 0, ratio: 1 }] };
      const ids = await store.makeDocuments();
      expect(ids).toEqual(['a']);
      expect(api.setKind).toHaveBeenCalledWith(['a'], 'document');
      expect(store.items().map((i) => i.id)).toEqual(['b']);
      expect(store.selectedCount()).toBe(0);
      expect(store.months()).toEqual([{ month: '2024-03', photos: 1, videos: 0, ratio: 1 }]);
      api.page.mockClear();
      await store.undoDocuments(ids);
      expect(api.setKind).toHaveBeenLastCalledWith(['a'], 'photo');
      expect(api.page).toHaveBeenCalledWith(null);
    });

    it('keeps the selection and the tiles when the server refuses', async () => {
      const { store } = setup();
      await store.load();
      store.toggle('a');
      api.setKind.mockRejectedValueOnce({ status: 409 });
      await expect(store.makeDocuments()).rejects.toEqual({ status: 409 });
      expect(store.items().map((i) => i.id)).toEqual(['a', 'b']);
      expect(store.selectedCount()).toBe(1);
    });
  });
});
