import { TestBed } from '@angular/core/testing';
import { PictureChanges, UploadHub } from '@swarm-keeper/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MapApi, type MapBounds, type MapCircle, type MapSummary } from './map-api';
import { MapStore } from './map.store';
import { PlaceEdits } from './place-edits';
import { PlacesApi } from './places-api';
import { FakePlacesApi } from './testing';
import { type FilterQuery, NO_FILTER } from './timeline-filter';

const FAVORITES = { ...NO_FILTER, favorite: 'yes' as const };
const HERE: MapBounds = { west: 0, south: 0, east: 10, north: 10 };

const circle = (place: string, change: Partial<MapCircle> = {}): MapCircle => ({
  ...{ place, latitude: 46, longitude: 9, count: 5, assetId: 'a', pictureVersion: 0 },
  ...change,
});
const summaryOf = (query: FilterQuery = {}): MapSummary => ({
  placed: query.favorite ? 1 : 5,
  unplaced: 2,
  bounds: { west: 9, south: 46, east: 9.5, north: 46.5 },
});

function later<T>() {
  let give!: (value: T) => void;
  const answer = new Promise<T>((resolve) => (give = resolve));
  return { answer, give };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('MapStore', () => {
  const api = {
    summary: vi.fn<(query?: FilterQuery) => Promise<MapSummary>>(),
    circles: vi.fn<(area: MapBounds, zoom: number, q?: FilterQuery) => Promise<MapCircle[]>>(),
  };

  beforeEach(() => {
    vi.useFakeTimers();
    api.summary.mockReset().mockImplementation(async (query) => summaryOf(query));
    api.circles
      .mockReset()
      .mockImplementation(async (_, zoom, query) => [
        circle(`${zoom + 3}.1.1`, { count: query?.favorite ? 1 : 5 }),
      ]);
    TestBed.configureTestingModule({
      providers: [
        MapStore,
        { provide: MapApi, useValue: api },
        { provide: PlacesApi, useValue: new FakePlacesApi() },
      ],
    });
  });
  afterEach(() => vi.useRealTimers());

  const open = () => {
    const store = TestBed.inject(MapStore);
    TestBed.tick();
    return store;
  };
  const places = (store: InstanceType<typeof MapStore>) => store.circles().map((c) => c.place);

  it('reads the summary first, then the circles of the part last looked at', async () => {
    const store = open();
    store.apply(NO_FILTER);
    await settle();
    expect([store.loaded(), store.placed(), store.unplaced()]).toEqual([true, 5, 2]);
    expect(store.bounds()).toEqual(summaryOf().bounds);
    expect(api.circles).not.toHaveBeenCalled();
    store.look(HERE, 5.7);
    await settle();
    expect(places(store)).toEqual(['8.1.1']);
    expect(store.ready()).toBe(true);
    // Half a screen more on every side, at a whole zoom.
    expect(api.circles.mock.calls).toEqual([[{ west: -5, south: -5, east: 15, north: 15 }, 5, {}]]);
  });

  it('a place given by hand is counted, under any filter', async () => {
    const store = open();
    store.apply(NO_FILTER);
    store.look(HERE, 5);
    await settle();
    api.summary.mockClear();
    api.circles.mockClear();
    const { changes } = store;
    const before = changes();
    await TestBed.inject(PlaceEdits).change(['a'], { latitude: 1, longitude: 2 }, false);
    await settle();
    expect(changes()).toBe(before + 1);
    expect(api.summary).toHaveBeenCalledOnce();
    expect(api.circles).toHaveBeenCalledOnce();
  });

  it('a look before the counts are in waits for them', async () => {
    const summary = later<MapSummary>();
    api.summary.mockReturnValueOnce(summary.answer);
    const store = open();
    store.apply(NO_FILTER);
    store.look(HERE, 5);
    await settle();
    expect(api.circles).not.toHaveBeenCalled();
    summary.give(summaryOf());
    await settle();
    expect(places(store)).toEqual(['8.1.1']);
  });

  it('never sends the place, and does not read again when only that changes', async () => {
    const store = open();
    store.apply({ ...FAVORITES, place: '8.1.1' });
    store.look(HERE, 5);
    await settle();
    expect(api.summary.mock.calls).toEqual([[{ favorite: true }]]);
    expect(api.circles.mock.calls[0]![2]).toEqual({ favorite: true });
    store.apply(FAVORITES);
    await settle();
    expect(api.summary).toHaveBeenCalledTimes(1);
  });

  it('asks nothing inside what it has read, at the same whole zoom', async () => {
    const store = open();
    store.apply(NO_FILTER);
    store.look(HERE, 5.2);
    await settle();
    store.look({ west: 4, south: 4, east: 14, north: 14 }, 5.9);
    // The same place, a turn around the world farther.
    store.look({ west: 364, south: 4, east: 374, north: 14 }, 5.9);
    await settle();
    expect(api.circles).toHaveBeenCalledTimes(1);
    expect(store.ready()).toBe(true);
    store.look({ west: 6, south: 4, east: 16, north: 14 }, 5.9);
    await settle();
    expect(api.circles).toHaveBeenCalledTimes(2);
    store.look({ west: 6, south: 4, east: 16, north: 14 }, 6);
    await settle();
    expect(api.circles).toHaveBeenCalledTimes(3);
  });

  it.each([
    [
      { west: 170, south: -80, east: 190, north: 80 },
      { west: 160, south: -90, east: -160, north: 90 },
    ],
    [
      { west: -200, south: 0, east: -180, north: 10 },
      { west: 150, south: -5, east: -170, north: 15 },
    ],
    [
      { west: 170, south: 0, east: -170, north: 10 },
      { west: 160, south: -5, east: -160, north: 15 },
    ],
    [
      { west: -300, south: 0, east: 300, north: 10 },
      { west: -180, south: -5, east: 180, north: 15 },
    ],
    [
      { west: 0.000001, south: 0, east: 0.004001, north: 0.002 },
      { west: -0.002, south: -0.001, east: 0.006, north: 0.003 },
    ],
  ])('asks for %o as %o', async (area, asked) => {
    const store = open();
    store.apply(NO_FILTER);
    store.look(area, 3);
    await settle();
    expect(api.circles.mock.calls[0]![0]).toEqual(asked);
  });

  it('keeps the circles until the next ones are in, and drops answers out of order', async () => {
    const store = open();
    store.apply(NO_FILTER);
    store.look(HERE, 5);
    await settle();
    const [six, seven] = [later<MapCircle[]>(), later<MapCircle[]>()];
    api.circles.mockReturnValueOnce(six.answer).mockReturnValueOnce(seven.answer);
    store.look(HERE, 6);
    store.look(HERE, 7);
    await settle();
    expect(places(store)).toEqual(['8.1.1']);
    expect(store.ready()).toBe(false);
    seven.give([circle('10.7.7')]);
    await settle();
    six.give([circle('9.6.6')]);
    await settle();
    expect(places(store)).toEqual(['10.7.7']);
    expect(store.ready()).toBe(true);
  });

  it('another filter: what comes for the earlier one is dropped, the shown stays until then', async () => {
    const store = open();
    store.apply(NO_FILTER);
    store.look(HERE, 5);
    await settle();
    const slow = later<MapSummary>();
    api.summary.mockReturnValueOnce(slow.answer);
    store.apply({ ...NO_FILTER, q: 'slow' });
    store.apply(FAVORITES);
    expect(store.circles()[0]!.count).toBe(5);
    await settle();
    slow.give({ placed: 99, unplaced: 99, bounds: null });
    await settle();
    expect([store.placed(), store.circles()[0]!.count]).toEqual([1, 1]);
    expect(store.shown()?.favorite).toBe('yes');
  });

  it('nothing with a place: no circles, and none asked for', async () => {
    const store = open();
    store.apply(NO_FILTER);
    store.look(HERE, 5);
    await settle();
    api.summary.mockResolvedValueOnce({ placed: 0, unplaced: 7, bounds: null });
    store.apply(FAVORITES);
    await settle();
    expect([places(store), store.ready(), store.unplaced()]).toEqual([[], true, 7]);
    expect(api.circles).toHaveBeenCalledTimes(1);
  });

  it('a failed reading is an error and leaves the circles; load reads again', async () => {
    const store = open();
    store.apply(NO_FILTER);
    store.look(HERE, 5);
    await settle();
    api.circles.mockRejectedValueOnce(new Error('offline'));
    store.look(HERE, 6);
    await settle();
    expect([store.error(), places(store)]).toEqual([true, ['8.1.1']]);
    // The next look is not taken for one that has been read.
    store.look(HERE, 6);
    await settle();
    expect([store.error(), places(store)]).toEqual([false, ['9.1.1']]);
    api.summary.mockRejectedValueOnce(new Error('offline'));
    store.apply(FAVORITES);
    await settle();
    expect([store.error(), places(store)]).toEqual([true, ['9.1.1']]);
    store.load();
    await settle();
    expect([store.error(), store.placed()]).toEqual([false, 1]);
  });

  it('reads again after an upload, and 5, 15 and 45 seconds later', async () => {
    const store = open();
    store.apply(NO_FILTER);
    store.look(HERE, 5);
    await settle();
    TestBed.inject(UploadHub).notifyChanged();
    TestBed.tick();
    await settle();
    expect(api.summary).toHaveBeenCalledTimes(2);
    expect(api.circles).toHaveBeenCalledTimes(2);
    for (const [after, times] of [
      [4_900, 2],
      [200, 3],
      [10_000, 4],
      [30_000, 5],
      [600_000, 5],
    ] as const) {
      await vi.advanceTimersByTimeAsync(after);
      expect(api.circles).toHaveBeenCalledTimes(times);
    }
  });

  it('a turned photo: the circles that may show it are read again', async () => {
    const store = open();
    store.apply(NO_FILTER);
    store.look(HERE, 5);
    await settle();
    api.circles.mockClear();
    const edits = {
      turn: 90,
      wanted: null,
      failed: false,
      pictureVersion: 1,
      width: 200,
      height: 300,
    } as const;
    TestBed.inject(PictureChanges).tell({ id: 'a', edits });
    await settle();
    expect(api.circles).toHaveBeenCalledOnce();
  });
});
