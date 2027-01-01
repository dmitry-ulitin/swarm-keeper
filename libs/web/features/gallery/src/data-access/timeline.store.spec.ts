import { TestBed } from '@angular/core/testing';
import type { TimelineItem, TimelineMonth, TimelinePage } from '@swarm-keeper/api-client';
import { PictureChanges, TagsApi, UploadHub } from '@swarm-keeper/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FaceChanges } from './face-changes';
import { FavoriteMarks } from './favorite-marks';
import { PlaceEdits } from './place-edits';
import { PlacesApi } from './places-api';
import { TagEdits } from './tag-edits';
import { FakePlacesApi, FakeTagsApi } from './testing';
import { TimelineApi } from './timeline-api';
import { type FilterQuery, NO_FILTER } from './timeline-filter';
import { MAX_LOADS, TimelineStore } from './timeline.store';
import { WordChanges } from './word-changes';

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
  favorite: false,
  pictureVersion: 0,
  ...change,
});

/** What the server holds: the pages of each month, newest month first. */
class FakeApi {
  data: Record<string, TimelineItem[][]> = {
    '2024-03': [[tile('a', '2024-03-02T10:00:00.000'), tile('b', '2024-03-01T10:00:00.000')]],
    '2023-12': [[tile('c', '2023-12-24T10:00:00.000')]],
  };
  /** What the family sees: left out when only private photos are asked for. */
  family = new Set<string>();
  summary = vi.fn(async (query: FilterQuery = {}) => ({ months: this.counts(query) }));
  monthPage = vi.fn((month: string, cursor: string | null, query: FilterQuery = {}) =>
    Promise.resolve(this.answer(month, cursor, query)),
  );
  asset = vi.fn(async (id: string) => tile(id, '2024-03-02T10:00:00.000', { status: 'ready' }));
  deleteAssets = vi.fn(async (ids: string[]) => {
    this.remove(ids);
    return { deleted: ids };
  });
  restoreAssets = vi.fn(async (ids: string[]) => ({ restored: ids, alreadyLive: [] }));
  join = vi.fn<(ids: string[]) => Promise<{ id: string }>>(async (ids) => {
    this.remove(ids);
    return { id: 'doc' };
  });
  split = vi.fn<(id: string) => Promise<unknown>>(async () => ({ assetIds: [] }));
  setKind = vi.fn<(ids: string[], kind: 'photo' | 'document') => Promise<{ changed: string[] }>>(
    async (ids, kind) => {
      if (kind === 'document') this.remove(ids);
      return { changed: ids };
    },
  );
  /** The server leaves alone what is already at the asked visibility. */
  setVisibility = vi.fn<
    (
      ids: string[],
      visibility: 'private' | 'family',
      leaveAlbums?: boolean,
    ) => Promise<{ changed: string[] }>
  >(async (ids) => ({ changed: ids.filter((id) => id !== 'already') }));

  setFavorite = vi.fn(async (ids: string[], favorite: boolean) => {
    this.star(ids, favorite);
    return { changed: ids };
  });

  star(ids: string[], favorite = true): void {
    for (const month of Object.keys(this.data)) {
      this.data[month] = this.data[month]!.map((page) =>
        page.map((item) => (ids.includes(item.id) ? { ...item, favorite } : item)),
      );
    }
  }

  /** The tags on the photos. */
  readonly tagged = new FakeTagsApi();
  /** The places given by hand. */
  readonly located = new FakePlacesApi();

  /** Who is named on the photos, for those a test says. */
  named: Record<string, string[]> = {};

  /** The photos each search finds, for those a test says. */
  found: Record<string, string[]> = {};

  private matching(items: TimelineItem[], query: FilterQuery): TimelineItem[] {
    return items.filter(
      (item) =>
        (query.visibility !== 'private' || !this.family.has(item.id)) &&
        (!query.favorite || item.favorite) &&
        (!query.q || !!this.found[query.q]?.includes(item.id)) &&
        (query.person ?? []).every((who) => this.named[item.id]?.includes(who)) &&
        (query.place !== 'none' || !this.located.places[item.id]) &&
        (query.tag ?? []).every((tag) => this.tagged.tags[item.id]?.includes(tag)),
    );
  }

  counts(query: FilterQuery = {}): TimelineMonth[] {
    return Object.keys(this.data)
      .sort()
      .reverse()
      .map((month) => {
        const items = this.matching(this.data[month]!.flat(), query);
        const videos = items.filter((item) => item.kind === 'video').length;
        return { month, photos: items.length - videos, videos, ratio: items.length * 1.5 };
      })
      .filter((month) => month.photos + month.videos > 0);
  }

  answer(month: string, cursor: string | null, query: FilterQuery = {}): TimelinePage {
    const pages = this.data[month] ?? [[]];
    const at = Number(cursor ?? 0);
    return {
      items: this.matching(pages[at] ?? [], query),
      nextCursor: at + 1 < pages.length ? String(at + 1) : null,
    };
  }

  remove(ids: string[]): void {
    for (const month of Object.keys(this.data)) {
      this.data[month] = this.data[month]!.map((page) =>
        page.filter((item) => !ids.includes(item.id)),
      );
    }
  }

  /** The next answer for a month waits until it is released. */
  hold(): (fail?: boolean) => void {
    let release!: (fail?: boolean) => void;
    this.monthPage.mockImplementationOnce(
      (month, cursor, query) =>
        new Promise((resolve, reject) => {
          const page = this.answer(month, cursor, query);
          release = (fail) => (fail ? reject(new Error('offline')) : resolve(page));
        }),
    );
    return (fail) => release(fail);
  }
}

async function settle() {
  for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

describe('TimelineStore', () => {
  let api: FakeApi;

  function setup() {
    TestBed.configureTestingModule({
      providers: [
        TimelineStore,
        { provide: TimelineApi, useValue: api },
        { provide: TagsApi, useValue: api.tagged },
        { provide: PlacesApi, useValue: api.located },
      ],
    });
    return { store: TestBed.inject(TimelineStore), hub: TestBed.inject(UploadHub) };
  }

  /** A store with the summary read and these months loaded. */
  async function opened(...months: string[]) {
    const { store, hub } = setup();
    await store.load();
    store.want(months);
    await settle();
    return { store, hub };
  }
  const ids = (store: { items(): TimelineItem[] }) => store.items().map((item) => item.id);
  const asked = () => api.monthPage.mock.calls.map(([month]) => month);

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.resetTestingModule();
    api = new FakeApi();
  });
  afterEach(() => vi.useRealTimers());

  describe('loading', () => {
    it('load reads the summary only; months start without items', async () => {
      const { store } = setup();
      expect(store.loaded()).toBe(false);
      await store.load();
      expect(store.loaded()).toBe(true);
      expect(store.months().map((m) => [m.month, m.status, m.photos])).toEqual([
        ['2024-03', 'idle', 2],
        ['2023-12', 'idle', 1],
      ]);
      expect(api.monthPage).not.toHaveBeenCalled();
      expect(store.items()).toEqual([]);
    });

    it('a failed summary is an error until it is read', async () => {
      api.summary.mockRejectedValueOnce(new Error('offline'));
      const { store } = setup();
      await store.load();
      expect(store.error()).toBe(true);
      expect(store.loaded()).toBe(false);
      await store.load();
      expect(store.error()).toBe(false);
      expect(store.months()).toHaveLength(2);
    });

    it('want loads the months asked for, three at a time, in the given order', async () => {
      const names = ['2024-05', '2024-04', '2024-03', '2024-02', '2024-01'];
      api.data = Object.fromEntries(names.map((m) => [m, [[tile(m, `${m}-02T10:00:00.000`)]]]));
      const { store } = setup();
      await store.load();
      const release = [api.hold(), api.hold(), api.hold()];
      store.want(['2024-03', '2024-02', '2024-04', '2024-01', '2024-05']);
      await settle();
      expect(asked()).toEqual(['2024-03', '2024-02', '2024-04']);
      release[1]!();
      await settle();
      expect(asked()).toEqual(['2024-03', '2024-02', '2024-04', '2024-01', '2024-05']);
      release[0]!();
      release[2]!();
      await settle();
      expect(ids(store)).toEqual(names);
      store.want(names);
      await settle();
      expect(api.monthPage).toHaveBeenCalledTimes(5);
    });

    it('a month no longer wanted is not requested; one already on its way still lands', async () => {
      const names = ['2024-05', '2024-04', '2024-03', '2024-02', '2024-01'];
      api.data = Object.fromEntries(names.map((m) => [m, [[tile(m, `${m}-02T10:00:00.000`)]]]));
      const { store } = setup();
      await store.load();
      const release = [api.hold(), api.hold(), api.hold()];
      store.want(names);
      store.want(['2024-01']);
      release.forEach((go) => go());
      await settle();
      expect(asked()).toEqual(['2024-05', '2024-04', '2024-03', '2024-01']);
      expect(ids(store)).toEqual(['2024-05', '2024-04', '2024-03', '2024-01']);
    });

    it('a month over one page is read to its end', async () => {
      api.data['2024-03']!.push([tile('b2', '2024-03-01T09:00:00.000')]);
      const { store } = await opened('2024-03');
      expect(api.monthPage.mock.calls).toEqual([
        ['2024-03', null, {}],
        ['2024-03', '1', {}],
      ]);
      expect(ids(store)).toEqual(['a', 'b', 'b2']);
      expect(store.months()[0]!.status).toBe('ready');
    });

    it('it stops between pages when no longer wanted, and goes on from there later', async () => {
      api.data['2024-03']!.push([tile('b2', '2024-03-01T09:00:00.000')]);
      const { store } = setup();
      await store.load();
      const release = api.hold();
      store.want(['2024-03']);
      store.want([]);
      release();
      await settle();
      expect(ids(store)).toEqual(['a', 'b']);
      expect(store.months()[0]!.status).toBe('idle');
      store.want(['2024-03']);
      await settle();
      expect(api.monthPage).toHaveBeenLastCalledWith('2024-03', '1', {});
      expect(ids(store)).toEqual(['a', 'b', 'b2']);
    });

    it('a failed month is failed alone, is not asked again by itself, and loads on retry', async () => {
      const { store } = setup();
      await store.load();
      api.monthPage.mockRejectedValueOnce(new Error('offline'));
      store.want(['2024-03', '2023-12']);
      await settle();
      expect(store.months().map((m) => m.status)).toEqual(['failed', 'ready']);
      expect(store.error()).toBe(false);
      store.want(['2023-12', '2024-03']);
      await settle();
      expect(api.monthPage).toHaveBeenCalledTimes(2);
      store.retry('2024-03');
      await settle();
      expect(ids(store)).toEqual(['a', 'b', 'c']);
    });

    it('a reload keeps what is shown until the new reading replaces it whole', async () => {
      const { store } = await opened('2024-03');
      api.data['2024-03'] = [
        [tile('new', '2024-03-03T10:00:00.000')],
        [tile('a', '2024-03-02T10:00:00.000')],
      ];
      // Still near the screen: it is read again at once.
      const release = api.hold();
      await store.load();
      await settle();
      expect(store.months()[0]!.stale).toBe(true);
      expect(ids(store)).toEqual(['a', 'b']);
      release();
      await settle();
      expect(ids(store)).toEqual(['new', 'a']);
      expect(store.months()[0]!.stale).toBe(false);
    });

    it('a failed re-reading keeps what is shown and does not repeat by itself', async () => {
      const { store } = await opened('2024-03');
      api.monthPage.mockRejectedValueOnce(new Error('offline'));
      await store.load();
      await settle();
      expect(ids(store)).toEqual(['a', 'b']);
      expect(store.months()[0]!.status).toBe('ready');
      expect(api.monthPage).toHaveBeenCalledTimes(2);
    });

    it('a failed re-reading is tried again when the timeline is read again', async () => {
      const { store } = await opened('2024-03');
      api.monthPage.mockRejectedValueOnce(new Error('offline'));
      await store.load();
      await settle();
      expect(store.months()[0]!.stale).toBe(true);
      await store.load();
      await settle();
      expect(store.months()[0]!.stale).toBe(false);
    });

    it('an answer asked for before a reload lands, and is read again', async () => {
      const { store } = setup();
      await store.load();
      const release = api.hold();
      store.want(['2024-03']);
      await settle();
      const again = api.hold();
      await store.load();
      release();
      await settle();
      expect(ids(store)).toEqual(['a', 'b']);
      expect(store.months()[0]!.stale).toBe(true);
      again();
      await settle();
      expect(store.months()[0]!.stale).toBe(false);
      expect(api.monthPage).toHaveBeenCalledTimes(2);
    });

    it('a long month never loses its tiles, however often the timeline is read again', async () => {
      const page = (n: number) => [tile(`p${n}`, `2024-03-2${9 - n}T10:00:00.000`)];
      api.data['2024-03'] = [page(0), page(1), page(2), page(3)];
      const { store } = setup();
      await store.load();
      let release = api.hold();
      store.want(['2024-03']);
      await settle();
      // An upload runs: the timeline is read again during every page.
      for (let shown = 1; shown <= 3; shown++) {
        const go = release;
        release = api.hold();
        await store.load();
        go();
        await settle();
        expect(store.items()).toHaveLength(shown);
      }
      release();
      await settle();
      expect(ids(store)).toEqual(['p0', 'p1', 'p2', 'p3']);
      expect(store.months()[0]).toMatchObject({ status: 'ready', stale: false });
    });

    it('a photo deleted while its month is being read does not come back', async () => {
      const { store } = await opened('2024-03');
      const release = api.hold();
      await store.load();
      await settle();
      store.toggle('a');
      await store.deleteSelected();
      // The answer was made before the photo went.
      release();
      await settle();
      expect(ids(store)).toEqual(['b']);
    });

    it('a recount that overtakes a reload does the work of both', async () => {
      const { store } = setup();
      let release!: () => void;
      const slow = async () => {
        await new Promise<void>((resolve) => (release = resolve));
        return { months: api.counts() };
      };
      api.summary.mockImplementationOnce(slow);
      const first = store.load();
      await store.refreshSummary();
      release();
      await first;
      expect(store.loaded()).toBe(true);
      expect(store.months()).toHaveLength(2);

      store.want(['2024-03']);
      await settle();
      store.want([]);
      api.summary.mockImplementationOnce(slow);
      const again = store.load();
      await store.refreshSummary();
      release();
      await again;
      expect(store.months()[0]!.stale).toBe(true);
    });

    it('says so when both fail', async () => {
      api.summary.mockRejectedValue(new Error('offline'));
      const { store } = setup();
      await Promise.all([store.load(), store.refreshSummary()]);
      expect(store.error()).toBe(true);
    });

    it('a finished upload reads the summary at most once per 2 s', async () => {
      const { hub } = await opened();
      TestBed.tick();
      expect(api.summary).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 5; i++) {
        hub.notifyChanged();
        TestBed.tick();
        await vi.advanceTimersByTimeAsync(100);
      }
      await settle();
      expect(api.summary).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2000);
      await settle();
      expect(api.summary).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(10_000);
      await settle();
      expect(api.summary).toHaveBeenCalledTimes(3);
    });
  });

  describe('processing', () => {
    it('a poll that finds nothing new leaves the tiles alone', async () => {
      const busy = tile('p', '2024-03-02T10:00:00.000', { status: 'processing' });
      api.data['2024-03'] = [[busy]];
      api.asset.mockImplementation(async () => ({ ...busy }));
      const { store } = await opened('2024-03');
      const shown = store.months();
      await store.pollProcessing();
      expect(store.months()).toBe(shown);
      api.asset.mockRejectedValue(new Error('offline'));
      await store.pollProcessing();
      expect(store.months()).toBe(shown);
    });

    it('polls at most 20 processing items every 5 s and replaces them when ready', async () => {
      api.data['2024-03'] = [
        Array.from({ length: 25 }, (_, i) =>
          tile(`p${i}`, '2024-03-02T10:00:00.000', {
            status: 'processing',
            width: null,
            height: null,
          }),
        ),
      ];
      const { store } = await opened('2024-03');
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

    it('moves an item to the month of its new date and re-reads the counts', async () => {
      // Uploaded today: until its EXIF is read it sorts by the upload, at the top.
      api.data['2026-12'] = [[tile('new', '2026-12-16T08:49:00.000', { status: 'processing' })]];
      const { store } = await opened('2026-12', '2024-03');
      store.toggle('new');
      const placed = tile('new', '2024-03-01T12:00:00.000');
      api.asset.mockImplementation(async () => placed);
      api.data = { '2024-03': [[...api.data['2024-03']![0]!, placed]] };
      await store.pollProcessing();
      expect(ids(store)).toEqual(['a', 'new', 'b']);
      expect(store.months()).toHaveLength(1);
      expect(store.months()[0]).toMatchObject({ month: '2024-03', photos: 3, stale: false });
      expect(api.summary).toHaveBeenCalledTimes(2);
      expect(store.selectedItems()).toEqual([placed]);
    });

    it('an item that moved to a month not loaded waits for that month', async () => {
      api.data['2026-12'] = [[tile('new', '2026-12-16T08:49:00.000', { status: 'processing' })]];
      const { store } = await opened('2026-12');
      const placed = tile('new', '2023-12-25T10:00:00.000');
      api.asset.mockImplementation(async () => placed);
      delete api.data['2026-12'];
      api.data['2023-12']![0]!.unshift(placed);
      await store.pollProcessing();
      expect(ids(store)).toEqual([]);
      store.want(['2023-12']);
      await settle();
      expect(ids(store)).toEqual(['new', 'c']);
    });
  });

  describe('the photo to bring to the screen', () => {
    it('takes the month of a loaded item without a request', async () => {
      const { store } = await opened('2024-03');
      await store.reveal('b');
      expect(store.revealing()).toEqual({ id: 'b', month: '2024-03' });
      expect(api.asset).not.toHaveBeenCalled();
      store.revealed();
      expect(store.revealing()).toBeNull();
    });

    it('asks for one that is not loaded', async () => {
      const { store } = await opened('2024-03');
      api.asset.mockResolvedValueOnce(tile('c', '2023-12-24T10:00:00.000'));
      await store.reveal('c');
      expect(api.asset).toHaveBeenCalledWith('c');
      expect(store.revealing()).toEqual({ id: 'c', month: '2023-12' });
    });

    it('reveals nothing when the photo is gone', async () => {
      const { store } = await opened('2024-03');
      await store.reveal('a');
      api.asset.mockRejectedValueOnce({ status: 404 });
      await store.reveal('gone');
      expect(store.revealing()).toBeNull();
    });

    it('a later photo, or the person scrolling, wins over an answer still on its way', async () => {
      const { store } = await opened('2024-03');
      let answer!: (item: TimelineItem) => void;
      const slow = () => new Promise<TimelineItem>((resolve) => (answer = resolve));
      api.asset.mockImplementationOnce(slow);
      const first = store.reveal('c');
      await store.reveal('b');
      answer(tile('c', '2023-12-24T10:00:00.000'));
      await first;
      expect(store.revealing()?.id).toBe('b');
      api.asset.mockImplementationOnce(slow);
      const second = store.reveal('c');
      store.revealed();
      answer(tile('c', '2023-12-24T10:00:00.000'));
      await second;
      expect(store.revealing()).toBeNull();
    });
  });

  describe('visibility', () => {
    it('setVisibility sends the ids, patches the changed items and returns them', async () => {
      api.data['2024-03'] = [
        [
          tile('a', '2024-03-02T10:00:00.000', { visibility: 'private' }),
          tile('already', '2024-03-01T10:00:00.000', { visibility: 'family' }),
        ],
      ];
      const { store } = await opened('2024-03');
      const changed = await store.setVisibility(['a', 'already', 'not-loaded'], 'family');
      expect(api.setVisibility).toHaveBeenCalledWith(
        ['a', 'already', 'not-loaded'],
        'family',
        false,
      );
      expect(changed).toEqual(['a', 'not-loaded']);
      expect(store.items().map((i) => i.visibility)).toEqual(['family', 'family']);
    });

    it('setVisibility sends over 500 ids in chunks', async () => {
      const { store } = await opened('2024-03');
      const ids = Array.from({ length: 501 }, (_, i) => `id${i}`);
      expect(await store.setVisibility(ids, 'private', true)).toHaveLength(501);
      expect(api.setVisibility).toHaveBeenCalledTimes(2);
      expect(api.setVisibility.mock.calls[1]).toEqual([['id500'], 'private', true]);
    });

    it('selectionVisibility tells what the selection allows', async () => {
      api.data['2024-03'] = [
        [
          tile('mine-private', '2024-03-03T10:00:00.000', { visibility: 'private' }),
          tile('mine-family', '2024-03-02T10:00:00.000', { visibility: 'family' }),
          tile('theirs', '2024-03-01T10:00:00.000', { canChangeVisibility: false }),
        ],
      ];
      const { store } = await opened('2024-03');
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

  describe('ranges and months', () => {
    const picked = (store: { selected(): ReadonlySet<string> }) => new Set(store.selected());

    beforeEach(() => {
      api.data['2024-01'] = [
        [tile('x', '2024-01-09T10:00:00.000')],
        [tile('y', '2024-01-08T10:00:00.000')],
      ];
    });

    it('a range loads the months in between and selects all of it at once', async () => {
      const { store } = await opened('2024-03', '2023-12');
      store.toggle('b');
      const done = store.selectTo('c');
      expect(store.gathering()).toBe(true);
      expect(store.selectedCount()).toBe(1);
      await settle();
      expect(await done).toBe('done');
      expect(picked(store)).toEqual(new Set(['b', 'x', 'y', 'c']));
      expect(store.selectedItems()).toHaveLength(4);
      expect(store.gathering()).toBe(false);
    });

    it('a range upwards does the same', async () => {
      const { store } = await opened('2024-03', '2023-12');
      store.toggle('c');
      const done = store.selectTo('a');
      await settle();
      expect(await done).toBe('done');
      expect(picked(store)).toEqual(new Set(['a', 'b', 'x', 'y', 'c']));
    });

    it('a range inside what is loaded needs no request', async () => {
      const { store } = await opened('2024-03', '2024-01', '2023-12');
      api.monthPage.mockClear();
      store.toggle('a');
      expect(await store.selectTo('c')).toBe('done');
      expect(store.selectedCount()).toBe(5);
      expect(api.monthPage).not.toHaveBeenCalled();
    });

    it('the newer month is completed, the older one only as far as the photo', async () => {
      api.data['2023-12'] = [
        [tile('c', '2023-12-24T10:00:00.000')],
        [tile('c2', '2023-12-23T10:00:00.000')],
      ];
      const { store } = await opened('2024-03');
      const release = api.hold();
      store.want(['2023-12']);
      await settle();
      store.want([]);
      release();
      await settle();
      const first = api.hold();
      store.want(['2024-01']);
      await settle();
      store.want([]);
      first();
      await settle();
      expect(ids(store)).toEqual(['a', 'b', 'x', 'c']);
      api.monthPage.mockClear();
      store.toggle('c');
      const done = store.selectTo('x');
      await settle();
      expect(await done).toBe('done');
      expect(picked(store)).toEqual(new Set(['x', 'y', 'c']));
      expect(asked()).not.toContain('2023-12');
    });

    it('loads at most MAX_LOADS months at once, those on the screen first', async () => {
      for (const month of ['2023-08', '2023-09', '2023-10', '2023-11']) {
        api.data[month] = [[tile(`m${month}`, `${month}-05T10:00:00.000`)]];
      }
      api.data['2023-01'] = [[tile('old', '2023-01-05T10:00:00.000')]];
      const { store } = await opened('2024-03', '2023-08');
      store.toggle('m2023-08');
      api.monthPage.mockClear();
      const releases = Array.from({ length: MAX_LOADS }, () => api.hold());
      const done = store.selectTo('a');
      store.want(['2023-01']);
      expect(asked()).toEqual(['2024-01', '2023-12', '2023-11']);
      releases[1]!();
      await settle();
      expect(asked()[MAX_LOADS]).toBe('2023-01');
      for (const release of releases) release();
      await settle();
      expect(await done).toBe('done');
      expect(store.selectedCount()).toBe(9);
    });

    it('an upload during a range: the range has what lies between at the end', async () => {
      const { store } = await opened('2024-03', '2023-12');
      store.toggle('b');
      const release = api.hold();
      const done = store.selectTo('c');
      api.data['2024-02'] = [[tile('new', '2024-02-05T10:00:00.000')]];
      await store.load();
      release();
      await settle();
      expect(await done).toBe('done');
      expect(picked(store)).toEqual(new Set(['b', 'new', 'x', 'y', 'c']));
    });

    describe('after an upload into months already loaded', () => {
      /** All three months are loaded, then one photo comes to each; nothing is on the screen. */
      async function uploaded() {
        const { store } = await opened('2024-03', '2024-01', '2023-12');
        store.want([]);
        store.toggle('b');
        api.data['2024-03']![0]!.push(tile('b2', '2024-03-01T09:00:00.000'));
        api.data['2024-01']![0]!.push(tile('x2', '2024-01-08T20:00:00.000'));
        api.data['2023-12']![0]!.unshift(tile('c0', '2023-12-25T10:00:00.000'));
        await store.load();
        await settle();
        api.monthPage.mockClear();
        return store;
      }

      it('a range has the new photos of every month, the older end included', async () => {
        const store = await uploaded();
        const done = store.selectTo('c');
        expect(store.gathering()).toBe(true);
        await settle();
        expect(await done).toBe('done');
        expect(picked(store)).toEqual(new Set(['b', 'b2', 'x', 'x2', 'y', 'c0', 'c']));
      });

      it('a whole month has them too', async () => {
        const store = await uploaded();
        const done = store.toggleMonth('2024-01');
        await settle();
        expect(await done).toBe('done');
        expect(picked(store)).toEqual(new Set(['b', 'x', 'x2', 'y']));
      });

      it('a month that cannot be read again fails the range, and a second try reads it', async () => {
        const store = await uploaded();
        const release = api.hold();
        const done = store.selectTo('c');
        release(true);
        await settle();
        expect(await done).toBe('failed');
        expect(picked(store)).toEqual(new Set(['b']));
        const again = store.selectTo('c');
        await settle();
        expect(await again).toBe('done');
        expect(store.selectedCount()).toBe(7);
      });

      it('ends though uploads elsewhere keep coming: no month is read over and over', async () => {
        const store = await uploaded();
        const releases = [api.hold(), api.hold(), api.hold()];
        const done = store.selectTo('c');
        for (const release of releases) {
          release();
          await settle();
          await store.load();
          await settle();
        }
        expect(await done).toBe('done');
        expect(asked()).toHaveLength(4);
        expect(store.selectedCount()).toBe(7);
      });

      it('a month wholly selected is taken out at once, without reading it again', async () => {
        const { store } = await opened('2024-03', '2023-12');
        store.want([]);
        await store.toggleMonth('2024-03');
        await store.load();
        api.monthPage.mockClear();
        expect(await store.toggleMonth('2024-03')).toBe('done');
        expect(store.selectedCount()).toBe(0);
        expect(api.monthPage).not.toHaveBeenCalled();
      });
    });

    it('reads nothing more once the page is gone', async () => {
      for (const month of ['2023-08', '2023-09', '2023-10', '2023-11']) {
        api.data[month] = [[tile(`m${month}`, `${month}-05T10:00:00.000`)]];
      }
      const { store } = await opened('2024-03', '2023-08');
      store.toggle('b');
      const releases = Array.from({ length: MAX_LOADS }, () => api.hold());
      const done = store.selectTo('m2023-08');
      api.monthPage.mockClear();
      TestBed.resetTestingModule();
      expect(await done).toBe('cancelled');
      for (const release of releases) release();
      await settle();
      expect(api.monthPage).not.toHaveBeenCalled();
    });

    it('a month that cannot be read fails the range and leaves the selection', async () => {
      const { store } = await opened('2024-03', '2023-12');
      store.toggle('b');
      const release = api.hold();
      const done = store.selectTo('c');
      release(true);
      await settle();
      expect(await done).toBe('failed');
      expect(picked(store)).toEqual(new Set(['b']));
      expect(store.gathering()).toBe(false);
      expect(store.months().find((month) => month.month === '2024-01')?.status).toBe('failed');
      const again = store.selectTo('c');
      await settle();
      expect(await again).toBe('done');
      expect(store.selectedCount()).toBe(4);
    });

    it.each(['stopGathering', 'clearSelection'] as const)(
      '%s stops loading what nobody needs',
      async (stop) => {
        const { store } = await opened('2024-03', '2023-12');
        store.toggle('b');
        const release = api.hold();
        const done = store.selectTo('c');
        api.monthPage.mockClear();
        store[stop]();
        expect(await done).toBe('cancelled');
        release();
        await settle();
        expect(api.monthPage).not.toHaveBeenCalled();
        expect(store.gathering()).toBe(false);
        expect(store.selectedCount()).toBe(stop === 'clearSelection' ? 0 : 1);
      },
    );

    it('another selecting action takes the place of the one loading', async () => {
      const { store } = await opened('2024-03', '2023-12');
      store.toggle('b');
      const release = api.hold();
      const first = store.selectTo('c');
      store.toggle('a');
      expect(await first).toBe('cancelled');
      release();
      await settle();
      expect(picked(store)).toEqual(new Set(['b', 'a']));
    });

    it('after the photo selected last was deleted by someone else, a range is one photo', async () => {
      const { store } = await opened('2024-03', '2023-12');
      store.toggle('b');
      store.removeLocally(['b']);
      expect(await store.selectTo('c')).toBe('done');
      expect(picked(store)).toEqual(new Set(['c']));
    });

    it('a photo deleted in the viewer leaves the selection, the rest stays', async () => {
      const { store } = await opened('2024-03', '2023-12');
      for (const id of ['a', 'b', 'c']) store.toggle(id);
      store.removeLocally(['b']);
      expect(picked(store)).toEqual(new Set(['a', 'c']));
    });

    it('toggleMonth loads the month, selects it, then takes it out', async () => {
      const { store } = await opened('2024-03');
      store.toggle('a');
      const done = store.toggleMonth('2024-01');
      expect(store.gathering()).toBe(true);
      await settle();
      expect(await done).toBe('done');
      expect(picked(store)).toEqual(new Set(['a', 'x', 'y']));
      expect(await store.toggleMonth('2024-01')).toBe('done');
      expect(picked(store)).toEqual(new Set(['a']));
    });

    it('a partly selected month is completed first', async () => {
      const { store } = await opened('2024-03');
      store.toggle('b');
      await store.toggleMonth('2024-03');
      expect(picked(store)).toEqual(new Set(['a', 'b']));
    });

    it('pickedByMonth counts the selection by month', async () => {
      const { store } = await opened('2024-03', '2023-12');
      for (const id of ['a', 'b', 'c']) store.toggle(id);
      expect([...store.pickedByMonth()]).toEqual([
        ['2024-03', 2],
        ['2023-12', 1],
      ]);
    });

    it('a stretch follows the focus there and back', async () => {
      const { store } = await opened('2024-03', '2023-12');
      store.toggle('c');
      store.stretch('a', 'b', true);
      store.stretch('a', 'c', false);
      expect(picked(store)).toEqual(new Set(['a', 'b', 'c']));
      store.stretch('a', 'a', false);
      expect(picked(store)).toEqual(new Set(['a', 'c']));
    });

    it('a photo dropped by re-reading its month leaves the selection and starts no range', async () => {
      const { store } = await opened('2024-03', '2023-12');
      store.toggle('b');
      api.remove(['b']);
      await store.load();
      await settle();
      expect(store.selectedCount()).toBe(0);
      expect(await store.selectTo('c')).toBe('done');
      expect(picked(store)).toEqual(new Set(['c']));
    });
  });

  describe('selection', () => {
    it('toggle and clear selection', async () => {
      const { store } = await opened('2024-03');
      store.toggle('a');
      store.toggle('b');
      expect([...store.selected()]).toEqual(['a', 'b']);
      expect(store.selectedCount()).toBe(2);
      store.toggle('a');
      expect([...store.selected()]).toEqual(['b']);
      store.clearSelection();
      expect(store.selectedCount()).toBe(0);
    });

    it('the selection and what it allows survive its month becoming stale', async () => {
      const { store } = await opened('2024-03');
      store.toggle('a');
      await store.load();
      store.want(['2023-12']);
      await settle();
      expect([...store.selected()]).toEqual(['a']);
      expect(store.canDeleteSelection()).toBe(true);
      store.toggle('c');
      expect(store.selectedCount()).toBe(2);
    });

    it('a selected photo deleted by someone else leaves the selection when its month is read', async () => {
      const { store } = await opened('2024-03', '2023-12');
      for (const id of ['a', 'b', 'c']) store.toggle(id);
      api.remove(['a']);
      await store.load();
      store.want(['2024-03']);
      await settle();
      expect([...store.selected()]).toEqual(['b', 'c']);
    });

    it('a whole month deleted by someone else leaves the selection too', async () => {
      const { store } = await opened('2024-03', '2023-12');
      store.toggle('a');
      store.toggle('c');
      delete api.data['2023-12'];
      await store.load();
      expect([...store.selected()]).toEqual(['a']);
    });

    it('selects nothing that is not in the timeline', async () => {
      const { store } = await opened('2024-03');
      store.toggle('nobody');
      expect(store.selectedCount()).toBe(0);
    });

    it('canDeleteSelection is false when any selected item cannot be deleted', async () => {
      api.data['2024-03']![0]![1] = tile('b', '2024-03-01T10:00:00.000', { canDelete: false });
      const { store } = await opened('2024-03');
      expect(store.canDeleteSelection()).toBe(false);
      store.toggle('a');
      expect(store.canDeleteSelection()).toBe(true);
      store.toggle('b');
      expect(store.canDeleteSelection()).toBe(false);
    });

    it('deleteSelected removes the tiles and drops an emptied month', async () => {
      const { store } = await opened('2024-03');
      store.want(['2023-12']);
      await settle();
      store.toggle('c');
      store.toggle('b');
      const ids = await store.deleteSelected();
      expect(ids.sort()).toEqual(['b', 'c']);
      expect(api.deleteAssets).toHaveBeenCalledWith(['c', 'b']);
      expect(store.items().map((i) => i.id)).toEqual(['a']);
      expect(store.months()).toMatchObject([
        { month: '2024-03', photos: 1, videos: 0, stale: false },
      ]);
      expect(store.selectedCount()).toBe(0);
    });

    it('photos someone else deleted meanwhile do not stop the rest', async () => {
      const { store } = await opened('2024-03', '2023-12');
      for (const id of ['a', 'b', 'c']) store.toggle(id);
      const gone = new Set(['a', 'c']);
      const refuse = (list: string[]) => {
        const id = list.find((other) => gone.has(other));
        if (id) throw { status: 404, error: { code: 'NOT_FOUND', params: { id } } };
      };
      api.setVisibility.mockImplementation(async (list) => {
        refuse(list);
        return { changed: list };
      });
      expect(await store.setVisibility(['a', 'b'], 'private')).toEqual(['b']);
      expect([...store.selected()]).toEqual(['b', 'c']);
      api.deleteAssets.mockImplementation(async (list: string[]) => {
        refuse(list);
        api.remove([...list, ...gone]);
        return { deleted: list };
      });
      expect(await store.deleteSelected()).toEqual(['b']);
      expect(store.selectedCount()).toBe(0);
      expect(ids(store)).toEqual([]);
    });

    it('a selection over 500 is sent in chunks', async () => {
      const many = Array.from({ length: 501 }, (_, n) => tile(`id${n}`, '2024-03-02T10:00:00.000'));
      api.data = { '2024-03': [many.slice(0, 500), many.slice(500)] };
      const { store } = await opened('2024-03');
      for (const item of many) store.toggle(item.id);
      await store.deleteSelected();
      expect(api.deleteAssets.mock.calls.map(([ids]) => ids.length)).toEqual([500, 1]);
      expect(store.items()).toEqual([]);
    });

    it('restore calls restore in chunks and reads the timeline again', async () => {
      const { store } = await opened('2024-03');
      api.summary.mockClear();
      api.monthPage.mockClear();
      await store.restore(['a', 'b']);
      expect(api.restoreAssets).toHaveBeenCalledWith(['a', 'b']);
      expect(api.summary).toHaveBeenCalledTimes(1);
      await settle();
      expect(asked()).toEqual(['2024-03']);
    });
  });

  describe('make a document', () => {
    it('is offered only when every selected item is the caller’s own photo', async () => {
      api.data = {
        '2024-03': [
          [
            tile('a', '2024-03-02T10:00:00.000'),
            tile('v', '2024-03-02T09:00:00.000', { kind: 'video' }),
            tile('o', '2024-03-02T08:00:00.000', { canChangeVisibility: false }),
          ],
        ],
      };
      const { store } = await opened('2024-03');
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
      const { store } = await opened('2024-03');
      store.toggle('a');
      const ids = await store.makeDocuments();
      expect(ids).toEqual(['a']);
      expect(api.setKind).toHaveBeenCalledWith(['a'], 'document');
      expect(store.items().map((i) => i.id)).toEqual(['b']);
      expect(store.selectedCount()).toBe(0);
      expect(store.months()[0]).toMatchObject({ month: '2024-03', photos: 1, stale: false });
      api.summary.mockClear();
      api.monthPage.mockClear();
      await store.undoDocuments(ids);
      expect(api.setKind).toHaveBeenLastCalledWith(['a'], 'photo');
      expect(api.summary).toHaveBeenCalledTimes(1);
      await settle();
      expect(asked()).toEqual(['2024-03']);
    });

    it('offers joining for two or more own photos', async () => {
      api.data = {
        '2024-03': [
          [
            tile('a', '2024-03-02T10:00:00.000'),
            tile('b', '2024-03-02T09:30:00.000'),
            tile('v', '2024-03-02T09:00:00.000', { kind: 'video' }),
            tile('o', '2024-03-02T08:00:00.000', { canChangeVisibility: false }),
          ],
        ],
      };
      const { store } = await opened('2024-03');
      const offered = (...ids: string[]) => {
        store.clearSelection();
        for (const id of ids) store.toggle(id);
        return store.canJoinSelection();
      };
      expect(offered()).toBe(false);
      expect(offered('a')).toBe(false);
      expect(offered('a', 'b')).toBe(true);
      expect(offered('a', 'b', 'v')).toBe(false);
      expect(offered('a', 'b', 'o')).toBe(false);
    });

    it('joinSelection takes the tiles away; undoJoin brings them back', async () => {
      const { store } = await opened('2024-03');
      store.toggle('a');
      store.toggle('b');
      expect(await store.joinSelection()).toBe('doc');
      expect(api.join).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
      expect(store.items()).toEqual([]);
      expect(store.selectedCount()).toBe(0);
      api.summary.mockClear();
      await store.undoJoin('doc');
      expect(api.split).toHaveBeenCalledExactlyOnceWith('doc');
      expect(api.summary).toHaveBeenCalledTimes(1);
    });

    it('joins the others when a photo is there no more', async () => {
      api.data = {
        '2024-03': [['a', 'b', 'x'].map((id) => tile(id, '2024-03-02T10:00:00.000'))],
      };
      const { store } = await opened('2024-03');
      for (const id of ['a', 'x', 'b']) store.toggle(id);
      api.join.mockRejectedValueOnce({ error: { code: 'NOT_FOUND', params: { id: 'x' } } });
      expect(await store.joinSelection()).toBe('doc');
      expect(api.join).toHaveBeenLastCalledWith(['a', 'b']);
      expect(store.selectedCount()).toBe(0);
    });

    it('makes no document when none of them is there any more', async () => {
      const { store } = await opened('2024-03');
      store.toggle('a');
      store.toggle('b');
      for (const id of ['a', 'b']) {
        api.join.mockRejectedValueOnce({ error: { code: 'NOT_FOUND', params: { id } } });
      }
      await expect(store.joinSelection()).rejects.toThrow();
      expect(store.selectedCount()).toBe(0);
    });

    it('keeps the selection and the tiles when they cannot be joined', async () => {
      const { store } = await opened('2024-03');
      store.toggle('a');
      store.toggle('b');
      api.join.mockRejectedValueOnce({ status: 409 });
      await expect(store.joinSelection()).rejects.toEqual({ status: 409 });
      expect(store.items().map((i) => i.id)).toEqual(['a', 'b']);
      expect(store.selectedCount()).toBe(2);
    });

    it('keeps the selection and the tiles when the server refuses', async () => {
      const { store } = await opened('2024-03');
      store.toggle('a');
      api.setKind.mockRejectedValueOnce({ status: 409 });
      await expect(store.makeDocuments()).rejects.toEqual({ status: 409 });
      expect(store.items().map((i) => i.id)).toEqual(['a', 'b']);
      expect(store.selectedCount()).toBe(1);
    });
  });

  describe('people', () => {
    const VALYA = '01980000-0000-7000-8000-000000000001';
    const KOLYA = '01980000-0000-7000-8000-000000000002';

    async function openedPeople(...person: string[]) {
      api.named = { a: [VALYA, KOLYA], b: [VALYA, KOLYA], c: [VALYA] };
      const { store } = setup();
      store.apply({ ...NO_FILTER, person });
      store.want(['2024-03', '2023-12']);
      await settle();
      api.summary.mockClear();
      api.monthPage.mockClear();
      return store;
    }
    async function answer(id: string, named: string[], known: string[] | null = named) {
      api.named[id] = named;
      TestBed.inject(FaceChanges).tell(id, known);
      await settle();
    }

    it('are asked for all together', async () => {
      const store = await openedPeople(VALYA, KOLYA);
      expect(store.query()).toEqual({ person: [VALYA, KOLYA] });
      expect(ids(store)).toEqual(['a', 'b']);
    });

    it('a photo that lost the name leaves with its count, at once', async () => {
      const store = await openedPeople(VALYA, KOLYA);
      api.named['b'] = [KOLYA];
      TestBed.inject(FaceChanges).tell('b', [KOLYA]);
      expect(ids(store)).toEqual(['a']);
      await settle();
      expect(store.months().map(({ month, photos }) => [month, photos])).toEqual([['2024-03', 1]]);
    });

    it('it comes back with the name, whether or not the names are known here', async () => {
      const store = await openedPeople(VALYA);
      await answer('c', []);
      expect(ids(store)).toEqual(['a', 'b']);
      expect(store.months()).toHaveLength(1);
      await answer('c', [VALYA]);
      expect(ids(store)).toEqual(['a', 'b', 'c']);
      await answer('a', [], null);
      expect(ids(store)).toEqual(['b', 'c']);
    });

    it('an answer about somebody else on a photo shown reads nothing', async () => {
      await openedPeople(VALYA);
      await answer('a', [VALYA]);
      expect(api.summary).not.toHaveBeenCalled();
      expect(api.monthPage).not.toHaveBeenCalled();
    });

    it('without people in the filter an answer changes nothing here', async () => {
      const { store } = await opened('2024-03');
      api.summary.mockClear();
      await answer('a', []);
      expect(ids(store)).toEqual(['a', 'b']);
      expect(api.summary).not.toHaveBeenCalled();
    });
  });

  describe('a search', () => {
    async function searched(q: string) {
      api.found = { дача: ['a', 'b', 'c'] };
      const { store } = setup();
      store.apply({ ...NO_FILTER, q });
      store.want(['2024-03', '2023-12']);
      await settle();
      api.summary.mockClear();
      api.monthPage.mockClear();
      return store;
    }
    // Another tag every time: one that is there already changes nothing.
    let tags = 0;
    const retag = () =>
      void TestBed.inject(TagEdits).change(['b'], { add: [`Река ${++tags}`], remove: [] });
    const spot = () => ({ latitude: 46, longitude: ++tags });
    const tells: [string, () => void][] = [
      ['a tag', retag],
      ['a face', () => TestBed.inject(FaceChanges).tell('b', ['valya'])],
      ['a description or an album', () => TestBed.inject(WordChanges).tell()],
      ['a place', () => void TestBed.inject(PlaceEdits).change(['b'], spot(), false)],
    ];

    it.each(tells)('%s changed: what is found is read again', async (_, tell) => {
      const store = await searched('дача');
      store.toggle('b');
      store.toggle('c');
      api.found['дача'] = ['a', 'c'];
      tell();
      // Until the answer nobody knows which photos leave.
      expect(ids(store)).toEqual(['a', 'b', 'c']);
      await settle();
      expect(ids(store)).toEqual(['a', 'c']);
      expect(store.months().map(({ photos }) => photos)).toEqual([1, 1]);
      expect([...store.selected()]).toEqual(['c']);
      api.found['дача'] = ['a', 'b', 'c'];
      tell();
      await settle();
      expect(ids(store)).toEqual(['a', 'b', 'c']);
    });

    it('a month whose last photo leaves goes, and its photo from the selection', async () => {
      const store = await searched('дача');
      store.toggle('c');
      api.found['дача'] = ['a', 'b'];
      TestBed.inject(WordChanges).tell();
      await settle();
      expect(store.months().map(({ month }) => month)).toEqual(['2024-03']);
      expect(store.selectedCount()).toBe(0);
    });

    it.each(tells)('without one, %s changed reads nothing', async (_, tell) => {
      await searched('');
      tell();
      await settle();
      expect([api.summary.mock.calls, api.monthPage.mock.calls]).toEqual([[], []]);
    });
  });

  it('under "no place", a photo given one leaves with its count, and Undo brings it back', async () => {
    const { store } = setup();
    store.apply({ ...NO_FILTER, place: 'none' });
    store.want(['2024-03', '2023-12']);
    await settle();
    expect(ids(store)).toEqual(['a', 'b', 'c']);
    store.toggle('c');
    const edits = TestBed.inject(PlaceEdits);
    const { changes } = await edits.change(['b', 'c'], { latitude: 46, longitude: 9 }, false);
    await settle();
    expect(ids(store)).toEqual(['a']);
    expect(store.selectedCount()).toBe(0);
    expect(store.months().map(({ month, photos }) => [month, photos])).toEqual([['2024-03', 1]]);
    await edits.undo(changes);
    await settle();
    expect(ids(store)).toEqual(['a', 'b', 'c']);
  });

  it('a photo gone while places are given leaves the timeline', async () => {
    const { store } = setup();
    store.apply(NO_FILTER);
    store.want(['2024-03', '2023-12']);
    await settle();
    api.located.gone.add('b');
    api.data['2024-03'] = api.data['2024-03']!.map((page) => page.filter(({ id }) => id !== 'b'));
    api.summary.mockClear();
    const { changes } = await TestBed.inject(PlaceEdits).change(
      ['a', 'b'],
      { latitude: 46, longitude: 9 },
      false,
    );
    expect(changes).toHaveLength(2);
    await settle();
    expect(ids(store)).toEqual(['a', 'c']);
    expect(api.summary).toHaveBeenCalledOnce();
  });

  describe('tags', () => {
    async function openedTags(...tag: string[]) {
      api.tagged.tags = { a: ['Дача'], b: ['Дача', 'Лето'], c: ['Дача'] };
      const { store } = setup();
      store.apply({ ...NO_FILTER, tag });
      store.want(['2024-03', '2023-12']);
      await settle();
      api.summary.mockClear();
      api.monthPage.mockClear();
      return store;
    }
    const change = async (on: string[], add: string[], remove: string[] = []) => {
      const done = TestBed.inject(TagEdits).change(on, { add, remove });
      await settle();
      return (await done).changes;
    };

    it('under a tag, a photo that lost it leaves at once and Undo brings it back', async () => {
      const store = await openedTags('Дача');
      expect(ids(store)).toEqual(['a', 'b', 'c']);
      store.toggle('c');
      const changes = await change(['c'], [], ['дача']);
      expect(ids(store)).toEqual(['a', 'b']);
      expect(store.months().map(({ month, photos }) => [month, photos])).toEqual([['2024-03', 2]]);
      expect(store.selectedCount()).toBe(0);
      const undone = TestBed.inject(TagEdits).undo(changes);
      await settle();
      expect(await undone).toBe(true);
      expect(ids(store)).toEqual(['a', 'b', 'c']);
    });

    it('a photo that gets the tag joins', async () => {
      const store = await openedTags('Лето');
      expect(ids(store)).toEqual(['b']);
      await change(['a'], ['лето']);
      // The server finds it in any case; so does this one, once it is spelled as asked for.
      api.tagged.tags['a'] = ['Дача', 'Лето'];
      await store.load();
      await settle();
      expect(api.summary).toHaveBeenCalledTimes(2);
      expect(ids(store)).toEqual(['a', 'b']);
    });

    it('another tag, or no tag in the filter: nothing is read', async () => {
      const store = await openedTags('Дача');
      await change(['a'], ['Море'], ['Лето']);
      expect(ids(store)).toEqual(['a', 'b', 'c']);
      store.apply(NO_FILTER);
      await settle();
      api.summary.mockClear();
      api.monthPage.mockClear();
      await change(['a'], [], ['Дача']);
      expect(ids(store)).toEqual(['a', 'b', 'c']);
      expect([api.summary.mock.calls, api.monthPage.mock.calls]).toEqual([[], []]);
    });

    it('a photo that is gone leaves the timeline and the counts', async () => {
      const store = await openedTags();
      api.remove(['b']);
      api.tagged.gone.add('b');
      await change(['a', 'b'], ['Море']);
      expect(ids(store)).toEqual(['a', 'c']);
      expect(store.months()[0]!.photos).toBe(1);
    });

    it('unselect lets go of those and keeps the rest', async () => {
      const store = await openedTags();
      for (const id of ['a', 'b', 'c']) store.toggle(id);
      store.unselect(['a', 'c', 'elsewhere']);
      expect([...store.selected()]).toEqual(['b']);
    });
  });

  describe('favorites', () => {
    const FAVORITES = { ...NO_FILTER, favorite: 'yes' } as const;
    const stars = (store: { items(): TimelineItem[] }) =>
      store.items().flatMap((item) => (item.favorite ? [item.id] : []));
    const set = (ids: string[], favorite: boolean) =>
      TestBed.inject(FavoriteMarks).set(ids, favorite);

    /** The next mark waits until it is released, and reaches the server only then. */
    function holdMark(): (fail?: boolean) => void {
      let release!: (fail?: boolean) => void;
      api.setFavorite.mockImplementationOnce(
        (ids, favorite) =>
          new Promise((resolve, reject) => {
            release = (fail) => {
              if (fail) return reject(new Error('offline'));
              api.star(ids, favorite);
              resolve({ changed: ids });
            };
          }),
      );
      return (fail) => release(fail);
    }

    /** Only the favorites `starred`, their months loaded. */
    async function openedFavorites(...starred: string[]) {
      api.star(starred);
      const { store } = setup();
      store.apply(FAVORITES);
      store.want(['2024-03', '2023-12']);
      await settle();
      expect(ids(store)).toEqual(starred);
      return store;
    }

    it('a star shows on the tile and in the selection at once, and goes back when refused', async () => {
      const { store } = await opened('2024-03');
      store.toggle('a');
      const release = holdMark();
      const marking = set(['a'], true);
      marking.catch(() => undefined);
      expect(stars(store)).toEqual(['a']);
      expect(store.allFavoriteSelection()).toBe(true);
      await settle();
      release(true);
      await settle();
      expect(stars(store)).toEqual([]);
      expect(store.allFavoriteSelection()).toBe(false);
    });

    it('a month read while the mark is on its way does not bring the old star back', async () => {
      const { store } = await opened('2024-03');
      const release = holdMark();
      void set(['a', 'c'], true);
      store.want(['2024-03', '2023-12']);
      await store.load();
      await settle();
      expect(stars(store)).toEqual(['a', 'c']);
      release();
      await settle();
      expect(stars(store)).toEqual(['a', 'c']);
    });

    it('under Favorites a photo unmarked but not saved yet does not come back with its month', async () => {
      const store = await openedFavorites('a', 'b');
      const release = holdMark();
      void set(['b'], false);
      await store.load();
      await settle();
      expect(ids(store)).toEqual(['a']);
      release();
      await settle();
      expect(ids(store)).toEqual(['a']);
    });

    it('a check of what is still processing does not take a star back, asked before it or during', async () => {
      const busy = tile('p', '2024-03-02T10:00:00.000', { status: 'processing' });
      const done = { ...busy, status: 'ready' as const };
      api.data['2024-03'] = [[busy]];
      const { store } = await opened('2024-03');
      let answer!: (item: TimelineItem) => void;
      api.asset.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      const before = store.pollProcessing();
      const release = holdMark();
      void set(['p'], true);
      answer(done);
      await before;
      expect(stars(store)).toEqual(['p']);
      api.asset.mockImplementation(async () => done);
      await store.pollProcessing();
      expect(store.items()[0]).toMatchObject({ status: 'ready', favorite: true });
      await settle();
      release();
      await settle();
      expect(stars(store)).toEqual(['p']);
    });

    it('nor does an answer that comes after the star was saved', async () => {
      const busy = tile('p', '2024-03-02T10:00:00.000', { status: 'processing' });
      api.data['2024-03'] = [[busy]];
      const { store } = await opened('2024-03');
      let answer!: (item: TimelineItem) => void;
      api.asset.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      const check = store.pollProcessing();
      await set(['p'], true);
      answer({ ...busy, status: 'ready' });
      await check;
      expect(stars(store)).toEqual(['p']);
      // It is asked about again.
      expect(store.processingIds()).toEqual(['p']);
    });

    it('under Favorites an unmarked photo leaves at once, and comes back when marked again', async () => {
      const store = await openedFavorites('a', 'b', 'c');
      const release = holdMark();
      void set(['c'], false);
      expect(ids(store)).toEqual(['a', 'b']);
      await settle();
      release();
      await settle();
      expect(store.months().map((month) => [month.month, month.photos])).toEqual([['2024-03', 2]]);
      await set(['c'], true);
      store.want(['2024-03', '2023-12']);
      await settle();
      expect(ids(store)).toEqual(['a', 'b', 'c']);
    });

    it('under Favorites a refused unmarking brings the photo back', async () => {
      const store = await openedFavorites('a', 'b');
      api.setFavorite.mockRejectedValueOnce(new Error('offline'));
      set(['b'], false).catch(() => undefined);
      expect(ids(store)).toEqual(['a']);
      await settle();
      store.want(['2024-03']);
      await settle();
      expect(ids(store)).toEqual(['a', 'b']);
    });

    it('starSelected sends only what differs, and clears the selection', async () => {
      api.star(['b']);
      const { store } = await opened('2024-03', '2023-12');
      for (const id of ['a', 'b', 'c']) store.toggle(id);
      expect(store.allFavoriteSelection()).toBe(false);
      expect(await store.starSelected(true)).toEqual(['a', 'c']);
      expect(api.setFavorite.mock.calls).toEqual([[['a', 'c'], true]]);
      expect(store.selectedCount()).toBe(0);
      expect(stars(store)).toEqual(['a', 'b', 'c']);
    });

    it.each([
      ['everything', NO_FILTER, true],
      ['Favorites', FAVORITES, false],
    ])(
      'a second request fails under %s: only what is left to do stays selected',
      async (_, filter, to) => {
        const many = Array.from({ length: 501 }, (_, i) => `m${String(i).padStart(3, '0')}`);
        const at = '2024-03-02T10:00:00.000';
        api.data = { '2024-03': [many.map((id) => tile(id, at, { favorite: !to }))] };
        const { store } = setup();
        store.apply(filter);
        store.want(['2024-03']);
        await settle();
        await store.toggleMonth('2024-03');
        expect(store.selectedCount()).toBe(501);
        api.setFavorite.mockImplementationOnce(async (part, favorite) => {
          api.star(part, favorite);
          return { changed: part };
        });
        api.setFavorite.mockRejectedValueOnce(new Error('offline'));
        await expect(store.starSelected(to)).rejects.toThrow('offline');
        await settle();
        expect([...store.selected()]).toEqual(['m500']);
        expect(store.selectedItems()[0]!.favorite).toBe(!to);
      },
    );

    it('what is selected while the marks are on their way stays', async () => {
      const { store } = await opened('2024-03', '2023-12');
      store.toggle('a');
      const release = holdMark();
      const marking = store.starSelected(true);
      await settle();
      store.toggle('c');
      release();
      await marking;
      expect([...store.selected()]).toEqual(['c']);
    });

    it('a photo that is gone leaves the timeline and the counts', async () => {
      const { store } = await opened('2024-03');
      api.remove(['b']);
      api.setFavorite.mockRejectedValueOnce({
        error: { code: 'NOT_FOUND', params: { id: 'b' } },
      });
      await set(['a', 'b'], true);
      await settle();
      expect(ids(store)).toEqual(['a']);
      expect(store.months()[0]!.photos).toBe(1);
    });

    it('Favorites is another filter', async () => {
      api.star(['c']);
      const { store } = await opened('2024-03');
      store.apply(NO_FILTER);
      await settle();
      store.apply(FAVORITES);
      await settle();
      expect(store.query()).toEqual({ favorite: true });
      expect(store.months().map((month) => month.month)).toEqual(['2023-12']);
    });
  });

  describe('filter', () => {
    const PRIVATE = { ...NO_FILTER, show: 'private' } as const;

    /** The next summary waits until it is released, and answers what was true when asked. */
    function holdSummary(): (fail?: boolean) => void {
      let release!: (fail?: boolean) => void;
      api.summary.mockImplementationOnce(
        (query) =>
          new Promise((resolve, reject) => {
            const months = api.counts(query);
            release = (fail) => (fail ? reject(new Error('offline')) : resolve({ months }));
          }),
      );
      return (fail) => release(fail);
    }
    const months = (store: { months(): { month: string }[] }) =>
      store.months().map((month) => month.month);

    it('goes with the summary and the months', async () => {
      api.family.add('b');
      const { store } = setup();
      store.apply(PRIVATE);
      store.want(['2024-03']);
      await settle();
      expect(api.summary.mock.calls).toEqual([[{ visibility: 'private' }]]);
      expect(api.monthPage.mock.calls).toEqual([['2024-03', null, { visibility: 'private' }]]);
      expect(store.query()).toEqual({ visibility: 'private' });
      expect(ids(store)).toEqual(['a']);
    });

    it('keeps the old photos until the new counts are in, and reads no month meanwhile', async () => {
      api.family.add('b');
      const { store } = await opened('2024-03');
      const release = holdSummary();
      api.monthPage.mockClear();
      store.apply(PRIVATE);
      store.want(['2024-03', '2023-12']);
      await settle();
      expect(ids(store)).toEqual(['a', 'b']);
      expect(api.monthPage).not.toHaveBeenCalled();
      release();
      await settle();
      expect(ids(store)).toEqual(['a', 'c']);
    });

    it('an answer to the old filter is dropped', async () => {
      api.family.add('b');
      const { store } = setup();
      await store.load();
      const release = api.hold();
      store.want(['2024-03']);
      await settle();
      store.apply(PRIVATE);
      await settle();
      const again = api.hold();
      release();
      await settle();
      expect(ids(store)).toEqual([]);
      again();
      await settle();
      expect(ids(store)).toEqual(['a']);
      expect(store.months()[0]!.status).toBe('ready');
    });

    it('a failure of the old filter’s month does not fail the new one', async () => {
      const { store } = setup();
      await store.load();
      const release = api.hold();
      store.want(['2024-03']);
      await settle();
      store.apply(PRIVATE);
      await settle();
      release(true);
      await settle();
      expect(store.months()[0]!.status).toBe('ready');
    });

    it('the last of several quick changes wins, whatever order the answers come in', async () => {
      api.family.add('a').add('b');
      const { store } = await opened('2024-03');
      const first = holdSummary();
      store.apply(PRIVATE);
      const second = holdSummary();
      store.apply({ ...NO_FILTER, show: 'mine' });
      second();
      await settle();
      first();
      await settle();
      expect(store.query()).toEqual({ owner: 'me' });
      expect(months(store)).toEqual(['2024-03', '2023-12']);
    });

    it('an upload that ends during the change brings no old photos back', async () => {
      api.family.add('b').add('c');
      const { store, hub } = await opened('2024-03', '2023-12');
      const first = holdSummary();
      store.apply(PRIVATE);
      hub.notifyChanged();
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(3000);
      first();
      await settle();
      expect(months(store)).toEqual(['2024-03']);
      expect(ids(store)).toEqual(['a']);
    });

    it('a failed change shows no photos, and load tries the same filter again', async () => {
      api.family.add('b');
      const { store } = await opened('2024-03');
      const release = holdSummary();
      store.apply(PRIVATE);
      release(true);
      await settle();
      expect(store.error()).toBe(true);
      expect(store.months()).toEqual([]);
      await store.load();
      await settle();
      expect(store.error()).toBe(false);
      expect(ids(store)).toEqual(['a']);
    });

    it('while a failed change is tried again, the timeline is not said to be empty', async () => {
      const { store } = await opened('2024-03');
      const fail = holdSummary();
      store.apply(PRIVATE);
      fail(true);
      await settle();
      const release = holdSummary();
      void store.load();
      expect([store.error(), store.months().length, store.loaded()]).toEqual([false, 0, false]);
      release();
      await settle();
      expect(store.loaded()).toBe(true);
    });

    it('what is selected or being gathered while the new counts load goes with the old photos', async () => {
      api.family.add('c');
      const { store } = await opened('2024-03');
      const release = holdSummary();
      store.apply(PRIVATE);
      store.toggle('a');
      const ending = store.toggleMonth('2023-12');
      expect(store.gathering()).toBe(true);
      release();
      await settle();
      expect(store.gathering()).toBe(false);
      expect(await ending).toBe('cancelled');
      expect(store.selectedCount()).toBe(0);
    });

    it('what is selected while the new counts load goes when they cannot be read', async () => {
      const { store } = await opened('2024-03');
      const fail = holdSummary();
      store.apply(PRIVATE);
      store.toggle('a');
      fail(true);
      await settle();
      expect(store.months()).toEqual([]);
      expect(store.selectedCount()).toBe(0);
    });

    it('a change clears the selection and stops gathering', async () => {
      const { store } = await opened('2024-03');
      store.toggle('a');
      api.hold();
      const ending = store.selectTo('b').then(() => store.toggleMonth('2023-12'));
      await settle();
      expect(store.gathering()).toBe(true);
      store.apply(PRIVATE);
      expect(store.gathering()).toBe(false);
      expect(await ending).toBe('cancelled');
      expect(store.selectedCount()).toBe(0);
    });

    it('after a filter that found nothing, the next one is not empty before its counts are in', async () => {
      api.family.add('a').add('b').add('c');
      const { store } = setup();
      store.apply(PRIVATE);
      await settle();
      expect([store.loaded(), months(store)]).toEqual([true, []]);
      const release = holdSummary();
      store.apply(NO_FILTER);
      expect(store.loaded()).toBe(false);
      release();
      await settle();
      expect(store.loaded()).toBe(true);
    });

    it('the same filter again reads nothing', async () => {
      const { store } = setup();
      store.apply(PRIVATE);
      await settle();
      store.apply({ ...PRIVATE });
      await settle();
      expect(api.summary).toHaveBeenCalledTimes(1);
    });

    it('keeps the moment of the upload time while other conditions change', async () => {
      const { store } = setup();
      const DAY = { ...NO_FILTER, uploaded: 'day' } as const;
      store.apply(DAY);
      await settle();
      const { uploadedAfter } = store.query();
      expect(Date.parse(uploadedAfter!)).toBe(Date.now() - 24 * 60 * 60 * 1000);
      await vi.advanceTimersByTimeAsync(600_000);
      store.apply({ ...DAY, kind: 'video' });
      expect(store.query()).toEqual({ uploadedAfter, kind: 'video' });
      store.apply(NO_FILTER);
      store.apply(DAY);
      expect(store.query().uploadedAfter).not.toBe(uploadedAfter);
    });

    /** A private timeline with both months loaded; showing photos to the family is remembered. */
    async function privateTimeline() {
      api.setVisibility.mockImplementation(async (sent, visibility) => {
        for (const id of sent) {
          if (visibility === 'family') api.family.add(id);
          else api.family.delete(id);
        }
        return { changed: sent };
      });
      const { store } = setup();
      store.apply(PRIVATE);
      store.want(['2024-03', '2023-12']);
      await settle();
      return store;
    }

    it('photos shown to the family leave a private timeline and its counts', async () => {
      const store = await privateTimeline();
      store.toggle('a');
      await store.setVisibility(['a'], 'family');
      expect(ids(store)).toEqual(['b', 'c']);
      expect(store.selectedCount()).toBe(0);
      await settle();
      expect(store.months()[0]).toMatchObject({ photos: 1, status: 'ready', stale: false });
    });

    it('made private again, they are back', async () => {
      const store = await privateTimeline();
      await store.setVisibility(['a', 'c'], 'family');
      await settle();
      expect(ids(store)).toEqual(['b']);
      await store.setVisibility(['a', 'c'], 'private');
      await settle();
      expect(ids(store)).toEqual(['a', 'b', 'c']);
    });

    it('a change made in the viewer does the same', async () => {
      const store = await privateTimeline();
      api.family.add('a');
      store.patchVisibility(['a'], 'family');
      expect(ids(store)).toEqual(['b', 'c']);
      await settle();
      api.family.delete('a');
      store.patchVisibility(['a'], 'private');
      await settle();
      expect(ids(store)).toEqual(['a', 'b', 'c']);
    });

    it('when a later request fails, those shown leave and the others stay', async () => {
      const many = Array.from({ length: 501 }, (_, i) => `m${String(i).padStart(3, '0')}`);
      api.data = { '2024-03': [many.map((id) => tile(id, '2024-03-02T10:00:00.000'))] };
      const store = await privateTimeline();
      const works = api.setVisibility.getMockImplementation()!;
      api.setVisibility
        .mockImplementationOnce(works)
        .mockImplementationOnce(() => Promise.reject(new Error('offline')));
      await expect(store.setVisibility(many, 'family')).rejects.toThrow('offline');
      await settle();
      expect(ids(store)).toEqual(['m500']);
    });

    it('under another filter a photo shown to the family stays', async () => {
      const { store } = setup();
      store.apply({ ...NO_FILTER, show: 'mine' });
      store.want(['2024-03']);
      await settle();
      await store.setVisibility(['a'], 'family');
      expect(ids(store)).toEqual(['a', 'b']);
      expect(store.items()[0]!.visibility).toBe('family');
    });
  });

  it('a turned photo changes in place, selected or not', async () => {
    const { store } = await opened('2024-03');
    const [first, second] = store.items();
    store.toggle(first!.id);
    const edits = {
      turn: 90,
      wanted: null,
      failed: false,
      pictureVersion: 1,
      width: 200,
      height: 300,
    } as const;
    TestBed.inject(PictureChanges).tell({ id: first!.id, edits });
    const turned = { ...first, pictureVersion: 1, width: 200, height: 300 };
    expect(store.items()[0]).toEqual(turned);
    expect(store.items()[1]).toBe(second);
    expect(store.selectedItems()).toEqual([turned]);
  });
});
