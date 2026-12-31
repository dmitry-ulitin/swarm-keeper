import type { TimelineItem, TimelineMonth } from '@swarm-keeper/api-client';
import { describe, expect, it } from 'vitest';
import {
  type MonthView,
  addPage,
  dropItems,
  mergeSummary,
  patchItems,
  patchPicture,
  placeItem,
  reconcileSelection,
  replaceItems,
} from './timeline-months';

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
const at = (month: string, day: number) => `${month}-${String(day).padStart(2, '0')}T10:00:00.000`;
const counts = (month: string, photos: number, videos = 0): TimelineMonth => ({
  month,
  photos,
  videos,
  ratio: (photos + videos) * 1.5,
});
const ready = (month: string, ...items: TimelineItem[]): MonthView => ({
  ...counts(month, items.length),
  items,
  status: 'ready',
  cursor: null,
  stale: false,
});
const idle = (month: string, photos: number, change: Partial<MonthView> = {}): MonthView => ({
  ...counts(month, photos),
  items: [],
  status: 'idle',
  cursor: null,
  stale: false,
  ...change,
});
const ids = (month: MonthView | undefined) => month?.items.map((item) => item.id);

const a = tile('a', at('2024-03', 9));
const b = tile('b', at('2024-03', 5));
const c = tile('c', at('2023-12', 24));

describe('mergeSummary', () => {
  it('reload marks loaded months stale, retries failed ones, adds and removes months', () => {
    const before = [
      ready('2024-03', a, b),
      idle('2024-02', 4, { status: 'failed' }),
      ready('2023-12', c),
    ];
    const after = mergeSummary(
      before,
      [counts('2024-04', 1), counts('2024-03', 3), counts('2024-02', 4)],
      'reload',
    );
    expect(after.map((m) => [m.month, m.status, m.stale, m.photos])).toEqual([
      ['2024-04', 'idle', false, 1],
      ['2024-03', 'ready', true, 3],
      ['2024-02', 'idle', false, 4],
    ]);
    expect(after[1]!.items).toBe(before[0]!.items);
  });

  it('reload keeps the first pages of a month on the screen, to be read again once whole', () => {
    const [month] = mergeSummary(
      [idle('2024-03', 9, { items: [a, b], cursor: 'c1' })],
      [counts('2024-03', 10)],
      'reload',
    );
    expect(month).toMatchObject({ status: 'idle', cursor: 'c1', photos: 10, stale: true });
    expect(month!.items).toEqual([a, b]);
    const [whole] = addPage([month!], '2024-03', { items: [], nextCursor: null });
    expect(whole).toMatchObject({ status: 'ready', stale: true });
  });

  it('recount marks stale only a month whose number of items differs, and keeps the others', () => {
    const before = [ready('2024-03', a, b), ready('2023-12', c), idle('2023-11', 4)];
    const after = mergeSummary(
      before,
      [counts('2024-03', 2), counts('2023-12', 2), counts('2023-11', 4)],
      'recount',
    );
    expect(after.map((m) => m.stale)).toEqual([false, true, false]);
    expect(after[0]!.items).toBe(before[0]!.items);
    expect(after[1]!.items).toBe(before[1]!.items);
  });

  it('recount leaves a failed month and one half loaded as they are', () => {
    const before = [
      idle('2024-03', 9, { items: [a, b], cursor: 'c1' }),
      idle('2024-02', 4, { status: 'failed' }),
    ];
    expect(mergeSummary(before, [counts('2024-03', 9), counts('2024-02', 4)], 'recount')).toEqual(
      before,
    );
  });
});

describe('pages', () => {
  it('addPage appends, keeps the cursor, and completes the month on the last page', () => {
    const first = addPage([idle('2024-03', 2)], '2024-03', { items: [a], nextCursor: 'c1' });
    expect(first[0]).toMatchObject({ status: 'idle', cursor: 'c1' });
    const last = addPage(first, '2024-03', { items: [b], nextCursor: null });
    expect(last[0]).toMatchObject({ status: 'ready', cursor: null, stale: false });
    expect(ids(last[0])).toEqual(['a', 'b']);
  });

  it('an item in a page leaves the month it was shown in before', () => {
    const moved = tile('a', at('2023-12', 28));
    const months = [ready('2024-03', a, b), idle('2023-12', 2)];
    const added = addPage(months, '2023-12', { items: [moved, c], nextCursor: null });
    expect(added.map(ids)).toEqual([['b'], ['a', 'c']]);
    const replaced = replaceItems(
      [ready('2024-03', a, b), ready('2023-12', c)],
      '2023-12',
      [moved, c],
      false,
    );
    expect(replaced.map(ids)).toEqual([['b'], ['a', 'c']]);
  });

  it('a repeated item of the same month is shown once, as it came last', () => {
    const fresh = tile('a', at('2024-03', 2), { originalName: 'new.jpg' });
    const months = [idle('2024-03', 3, { items: [a, b], cursor: 'c1' })];
    const [month] = addPage(months, '2024-03', { items: [fresh], nextCursor: null });
    expect(month!.items).toEqual([b, fresh]);
  });

  it('replaceItems puts a new reading in place, stale when asked', () => {
    const months = [{ ...ready('2024-03', a, b), stale: true }];
    expect(replaceItems(months, '2024-03', [b], false)[0]).toMatchObject({
      items: [b],
      stale: false,
    });
    expect(replaceItems(months, '2024-03', [b], true)[0]).toMatchObject({
      items: [b],
      stale: true,
    });
  });

  it('a month read as empty goes away, and an answer for a month that is gone changes nothing', () => {
    expect(addPage([idle('2024-03', 1)], '2024-03', { items: [], nextCursor: null })).toEqual([]);
    expect(replaceItems([ready('2024-03', a)], '2024-03', [], false)).toEqual([]);
    const months = [ready('2024-03', a)];
    expect(addPage(months, '2020-01', { items: [], nextCursor: null })).toEqual(months);
  });
});

describe('items', () => {
  it('dropItems takes items and their counts away, and a complete month that became empty', () => {
    const video = tile('v', at('2024-03', 1), { kind: 'video' });
    const march = { ...ready('2024-03', a, b, video), photos: 2, videos: 1 };
    const other = ready('2022-01', tile('z', at('2022-01', 1)));
    const months = [march, ready('2023-12', c), idle('2023-11', 1), other];
    const after = dropItems(months, new Set(['a', 'v', 'c']));
    expect(after.map((m) => m.month)).toEqual(['2024-03', '2023-11', '2022-01']);
    expect(after[0]).toMatchObject({ photos: 1, videos: 0, ratio: 1.5 });
    expect(ids(after[0])).toEqual(['b']);
    expect(after[2]).toBe(other);
  });

  it('patchItems changes only the named items', () => {
    const december = ready('2023-12', c);
    const after = patchItems([ready('2024-03', a, b), december], new Set(['b']), {
      visibility: 'private',
    });
    expect(after[0]!.items.map((i) => i.visibility)).toEqual(['family', 'private']);
    expect(after[1]).toBe(december);
  });

  it('placeItem replaces an item in place when its date stays', () => {
    const wide = tile('b', b.sortAt, { width: 600 });
    const [month] = placeItem([ready('2024-03', a, b)], wide);
    expect(month!.items).toEqual([a, wide]);
    // 3:2 became 3:1.
    expect(month!.ratio).toBeCloseTo(4.5);
  });

  it('patchPicture gives one item another picture, and its month another height', () => {
    const [months, december] = [ready('2024-03', a, b), ready('2023-12', c)];
    const turned = { turn: 90, wanted: null, failed: false } as const;
    const change = { id: 'b', edits: { ...turned, pictureVersion: 1, width: 200, height: 300 } };
    const after = patchPicture([months, december], change);
    expect(after[0]!.items[0]).toBe(a);
    expect(after[0]!.items[1]).toEqual({ ...b, pictureVersion: 1, width: 200, height: 300 });
    // 3:2 became 2:3.
    expect(after[0]!.ratio).toBeCloseTo(1.5 + 2 / 3);
    expect(after[1]).toBe(december);
    // A month read since knows it already.
    expect(patchPicture(after, change)[0]).toBe(after[0]);
  });

  it('placeItem moves an item to its new date, within a month and across', () => {
    const inside = placeItem([ready('2024-03', a, b)], tile('a', at('2024-03', 1)));
    expect(ids(inside[0])).toEqual(['b', 'a']);
    const twin = tile('b2', at('2024-03', 1));
    const across = placeItem(
      [ready('2024-03', a, b, twin), ready('2023-12', c)],
      tile('b2', c.sortAt),
    );
    // Equal dates go by id, newest first.
    expect(across.map(ids)).toEqual([
      ['a', 'b'],
      ['c', 'b2'],
    ]);
    expect(across.map((m) => m.photos)).toEqual([2, 2]);
  });

  it('placeItem only takes the item away when its new month is not loaded there', () => {
    const moved = tile('a', at('2023-12', 1));
    const half = idle('2023-12', 9, { items: [c], cursor: 'c1' });
    expect(placeItem([ready('2024-03', a, b), half], moved).map(ids)).toEqual([['b'], ['c']]);
    expect(placeItem([ready('2024-03', a, b)], moved).map(ids)).toEqual([['b']]);
    const early = tile('a', at('2023-12', 30));
    expect(placeItem([ready('2024-03', a, b), half], early).map(ids)).toEqual([['b'], ['a', 'c']]);
  });
});

describe('reconcileSelection', () => {
  const chosen = new Map([a, b, c].map((item) => [item.id, item]));

  it('drops a chosen item of that month that is gone and updates one that changed', () => {
    const fresh = tile('b', b.sortAt, { canDelete: false });
    const after = reconcileSelection(chosen, '2024-03', [fresh]);
    expect([...after.keys()]).toEqual(['b', 'c']);
    expect(after.get('b')).toBe(fresh);
  });

  it('stays the same map when nothing chosen is concerned', () => {
    expect(reconcileSelection(chosen, '2020-01', [])).toBe(chosen);
    expect(reconcileSelection(chosen, '2024-03', [a, b])).toBe(chosen);
  });
});
