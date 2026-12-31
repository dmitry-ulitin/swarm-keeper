import { TestBed } from '@angular/core/testing';
import type { TimelineCovers, TimelineSummary } from '@swarm-keeper/api-client';
import { UploadHub } from '@swarm-keeper/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OverviewStore } from './overview.store';
import { TimelineApi } from './timeline-api';
import { type FilterQuery, NO_FILTER } from './timeline-filter';
import { REFRESH_MS } from './timeline.store';

const FAVORITES = { ...NO_FILTER, favorite: 'yes' as const };

/** One month whose count and cover tell which filter they answer. */
const summaryOf = (query: FilterQuery = {}): TimelineSummary => ({
  months: [{ month: '2021-08', photos: query.favorite ? 1 : 5, videos: 0, ratio: 1.5 }],
});
const coversOf = (query: FilterQuery = {}): TimelineCovers => {
  const cover = { assetId: query.favorite ? 'starred' : 'any', pictureVersion: 3 };
  return { years: [{ year: '2021', ...cover }], months: [{ month: '2021-08', ...cover }] };
};

/** An answer given when the test says so. */
function later<T>() {
  let give!: (value: T) => void;
  let fail!: () => void;
  const answer = new Promise<T>((resolve, reject) => {
    give = resolve;
    fail = () => reject(new Error('offline'));
  });
  return { answer, give, fail };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('OverviewStore', () => {
  const api = {
    summary: vi.fn(async (query?: FilterQuery) => summaryOf(query)),
    covers: vi.fn(async (query?: FilterQuery) => coversOf(query)),
  };

  beforeEach(() => {
    vi.useFakeTimers();
    api.summary.mockReset().mockImplementation(async (query) => summaryOf(query));
    api.covers.mockReset().mockImplementation(async (query) => coversOf(query));
    TestBed.configureTestingModule({
      providers: [OverviewStore, { provide: TimelineApi, useValue: api }],
    });
  });
  afterEach(() => vi.useRealTimers());

  const open = () => {
    const store = TestBed.inject(OverviewStore);
    TestBed.tick();
    return store;
  };
  const photos = (store: InstanceType<typeof OverviewStore>) => store.years()[0]?.photos;
  const cover = (store: InstanceType<typeof OverviewStore>) =>
    store.covers().get('2021-08')?.assetId;

  it('reads the counts and the covers of one filter', async () => {
    const store = open();
    expect(store.loaded()).toBe(false);
    store.apply({ ...FAVORITES, uploaded: 'day' });
    await settle();
    expect(store.loaded()).toBe(true);
    expect(store.years()).toEqual([
      {
        key: '2021',
        photos: 1,
        videos: 0,
        months: [{ key: '2021-08', photos: 1, videos: 0 }],
      },
    ]);
    expect([...store.covers()]).toEqual([
      ['2021', { assetId: 'starred', pictureVersion: 3 }],
      ['2021-08', { assetId: 'starred', pictureVersion: 3 }],
    ]);
    // The same moment for "the last 24 hours" in both.
    expect(api.covers.mock.calls[0]![0]).toEqual(api.summary.mock.calls[0]![0]);
  });

  it('shows the counts before the covers arrive', async () => {
    const covers = later<TimelineCovers>();
    api.covers.mockReturnValueOnce(covers.answer);
    const store = open();
    store.apply(NO_FILTER);
    await settle();
    expect(photos(store)).toBe(5);
    expect(store.covers().size).toBe(0);
    covers.give(coversOf());
    await settle();
    expect(cover(store)).toBe('any');
  });

  it('covers that fail leave the tiles; retryCovers reads only them', async () => {
    api.covers.mockRejectedValueOnce(new Error('offline'));
    const store = open();
    store.apply(NO_FILTER);
    await settle();
    expect([store.loaded(), store.error(), store.coversError()]).toEqual([true, false, true]);
    store.retryCovers();
    await settle();
    expect(store.coversError()).toBe(false);
    expect(cover(store)).toBe('any');
    expect(api.summary).toHaveBeenCalledTimes(1);
  });

  it('counts that fail are an error; load reads both again', async () => {
    api.summary.mockRejectedValueOnce(new Error('offline'));
    const store = open();
    store.apply(NO_FILTER);
    await settle();
    expect([store.loaded(), store.error()]).toEqual([false, true]);
    store.load();
    await settle();
    expect([store.loaded(), store.error()]).toEqual([true, false]);
    expect(cover(store)).toBe('any');
  });

  it('with nothing shown, the next search is not said to find nothing before its answer', async () => {
    api.summary.mockResolvedValueOnce({ months: [] });
    const store = open();
    store.apply({ ...NO_FILTER, q: 'nowhere' });
    await settle();
    expect([store.loaded(), store.years().length]).toEqual([true, 0]);
    const counts = later<TimelineSummary>();
    api.summary.mockReturnValueOnce(counts.answer);
    store.apply({ ...NO_FILTER, q: 'dacha' });
    await settle();
    expect(store.loaded()).toBe(false);
    counts.give(summaryOf());
    await settle();
    expect([store.loaded(), photos(store)]).toEqual([true, 5]);
  });

  it('keeps what is shown until the new counts are in, and never mixes covers', async () => {
    const store = open();
    store.apply(NO_FILTER);
    await settle();
    const [counts, covers] = [later<TimelineSummary>(), later<TimelineCovers>()];
    api.summary.mockReturnValueOnce(counts.answer);
    api.covers.mockReturnValueOnce(covers.answer);
    store.apply(FAVORITES);
    await settle();
    expect([photos(store), cover(store)]).toEqual([5, 'any']);
    counts.give(summaryOf({ favorite: true }));
    await settle();
    // Its own covers are still on the way: none, rather than the earlier filter's.
    expect([photos(store), cover(store)]).toEqual([1, undefined]);
    covers.give(coversOf({ favorite: true }));
    await settle();
    expect(cover(store)).toBe('starred');
  });

  it('says which filter the counts belong to', async () => {
    const store = open();
    expect(store.shown()).toBeNull();
    store.apply(FAVORITES);
    await settle();
    expect(store.shown()).toBe(FAVORITES);
    const counts = later<TimelineSummary>();
    api.summary.mockReturnValueOnce(counts.answer);
    store.apply(NO_FILTER);
    await settle();
    expect(store.shown()).toBe(FAVORITES);
    counts.give(summaryOf());
    await settle();
    expect(store.shown()).toBe(NO_FILTER);
  });

  it('covers that come first wait for their counts', async () => {
    const store = open();
    store.apply(NO_FILTER);
    await settle();
    const counts = later<TimelineSummary>();
    api.summary.mockReturnValueOnce(counts.answer);
    store.apply(FAVORITES);
    await settle();
    expect([photos(store), cover(store)]).toEqual([5, 'any']);
    counts.give(summaryOf({ favorite: true }));
    await settle();
    expect([photos(store), cover(store)]).toEqual([1, 'starred']);
  });

  it('drops the answers to an earlier filter, whichever order they come in', async () => {
    const [counts, covers] = [later<TimelineSummary>(), later<TimelineCovers>()];
    api.summary.mockReturnValueOnce(counts.answer);
    api.covers.mockReturnValueOnce(covers.answer);
    const store = open();
    store.apply(NO_FILTER);
    store.apply(FAVORITES);
    await settle();
    counts.give(summaryOf());
    covers.give(coversOf());
    await settle();
    expect([photos(store), cover(store)]).toEqual([1, 'starred']);
  });

  it('a filter whose counts fail shows none of the earlier ones', async () => {
    const store = open();
    store.apply(NO_FILTER);
    await settle();
    api.summary.mockRejectedValueOnce(new Error('offline'));
    store.apply(FAVORITES);
    await settle();
    expect([store.error(), store.loaded(), store.years().length]).toEqual([true, false, 0]);
    expect(store.covers().size).toBe(0);
  });

  it('reads again when an upload has finished, at most every REFRESH_MS', async () => {
    const store = open();
    store.apply(NO_FILTER);
    await settle();
    const hub = TestBed.inject(UploadHub);
    const covers = later<TimelineCovers>();
    for (let i = 0; i < 3; i++) {
      hub.notifyChanged();
      TestBed.tick();
      await settle();
    }
    expect(api.summary).toHaveBeenCalledTimes(2);
    api.covers.mockReturnValueOnce(covers.answer);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(api.summary).toHaveBeenCalledTimes(3);
    // Meanwhile the tiles keep their covers.
    expect(cover(store)).toBe('any');
  });

  it('reads on for a while after an upload: its date and preview come later', async () => {
    const store = open();
    store.apply(NO_FILTER);
    await settle();
    const hub = TestBed.inject(UploadHub);
    const upload = () => {
      hub.notifyChanged();
      TestBed.tick();
    };
    upload();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(api.summary).toHaveBeenCalledTimes(2);
    // Another file: the wait starts anew.
    upload();
    await settle();
    expect(api.summary).toHaveBeenCalledTimes(3);
    for (const [after, times] of [
      [4_900, 3],
      [200, 4],
      [10_000, 5],
      [30_000, 6],
      [600_000, 6],
    ] as const) {
      await vi.advanceTimersByTimeAsync(after);
      expect(api.summary).toHaveBeenCalledTimes(times);
    }
    upload();
    await settle();
    TestBed.resetTestingModule();
    const read = api.summary.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(api.summary).toHaveBeenCalledTimes(read);
  });
});
