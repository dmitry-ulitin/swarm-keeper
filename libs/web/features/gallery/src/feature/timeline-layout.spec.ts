import { justify } from '@swarm-keeper/web-ui';
import { describe, expect, it } from 'vitest';
import type { MonthView, TimelineItem } from '../data-access';
import { tile } from './testing';
import {
  type LayoutOptions,
  estimateHeight,
  findRow,
  heldTop,
  layoutTimeline,
  placeAt,
  topOf,
  visibleBlocks,
} from './timeline-layout';

const o: LayoutOptions = { width: 1000, rowHeight: 200, gap: 2, heading: 50 };
const SHAPES = [
  [3, 2],
  [4, 3],
  [3, 4],
  [16, 9],
  [9, 16],
  [1, 1],
  [5, 2],
] as const;

/** Shapes in a mixed order, the same every time. */
const items = (prefix: string, count: number): TimelineItem[] => {
  let seed = 7;
  return Array.from({ length: count }, (_, i) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const [width, height] = SHAPES[Math.floor((seed / 2147483648) * SHAPES.length)]!;
    return tile(`${prefix}${i}`, '2024-03-02T10:00:00.000', { width, height });
  });
};
const ratioOf = (list: readonly TimelineItem[]) =>
  list.reduce((sum, item) => sum + item.width! / item.height!, 0);

function month(
  name: string,
  list: readonly TimelineItem[],
  change: Partial<MonthView> = {},
): MonthView {
  return {
    month: name,
    photos: list.length,
    videos: 0,
    ratio: ratioOf(list),
    items: list,
    status: 'ready',
    cursor: null,
    stale: false,
    ...change,
  };
}

describe('estimateHeight', () => {
  it('comes close to the real rows', () => {
    const list = items('a', 500);
    for (const width of [343, 1384, 2500]) {
      for (const rowHeight of [120, 200, 300]) {
        const real = justify(list, width, rowHeight, 2).reduce((h, row) => h + row.height + 2, 0);
        const estimated = estimateHeight(ratioOf(list), 500, { ...o, width, rowHeight });
        expect(Math.abs(estimated / real - 1), `${width}/${rowHeight}`).toBeLessThan(0.15);
      }
    }
  });

  it('is one row when everything fits in it', () => {
    expect(estimateHeight(3, 2, o)).toBe(202);
  });

  it('is nothing for nothing, or before the width is known', () => {
    expect(estimateHeight(0, 0, o)).toBe(0);
    expect(estimateHeight(3, 2, { ...o, width: 0 })).toBe(0);
  });
});

describe('layoutTimeline', () => {
  it('puts months one under another, each with its heading', () => {
    const l = layoutTimeline(
      [month('2024-03', items('a', 20)), month('2023-12', items('b', 5))],
      o,
    );
    const [a, b] = l.blocks;
    expect(a!.top).toBe(0);
    expect(a!.rows[0]!.top).toBe(50);
    expect(a!.rows[1]!.top).toBeCloseTo(50 + a!.rows[0]!.height + 2);
    expect(b!.top).toBeCloseTo(a!.top + a!.height);
    expect(l.height).toBeCloseTo(b!.top + b!.height);
    expect(a!.rest).toBeNull();
    expect(a!.rows.flatMap((row) => row.tiles.map((t) => t.item.id))).toHaveLength(20);
  });

  it('reserves the estimate for a month that is not loaded', () => {
    const l = layoutTimeline(
      [month('2024-03', [], { status: 'idle', photos: 40, videos: 2, ratio: 60 })],
      o,
    );
    expect(l.blocks[0]).toMatchObject({
      rows: [],
      rest: { top: 50, height: estimateHeight(60, 42, o) },
    });
    expect(l.height).toBeCloseTo(50 + estimateHeight(60, 42, o));
  });

  it('estimates only what is missing of a month that began to load', () => {
    const list = items('a', 40);
    const l = layoutTimeline(
      [month('2024-03', list.slice(0, 10), { status: 'idle', photos: 40, ratio: ratioOf(list) })],
      o,
    );
    const [block] = l.blocks;
    const shown = block!.rows.at(-1)!;
    expect(block!.rows.flatMap((row) => row.tiles)).toHaveLength(10);
    expect(block!.rest!.top).toBeCloseTo(shown.top + shown.height + 2);
    expect(block!.rest!.height).toBeCloseTo(estimateHeight(ratioOf(list.slice(10)), 30, o));
  });

  it('counts a photo without a size as square and a panorama as 4:1, like the rows', () => {
    const list = [
      tile('a', '2024-03-02T10:00:00.000', { width: null, height: null }),
      tile('b', '2024-03-02T10:00:00.000', { width: 5000, height: 500 }),
    ];
    const l = layoutTimeline(
      [month('2024-03', list, { status: 'idle', photos: 3, ratio: 1 + 4 + 1.5 })],
      o,
    );
    expect(l.blocks[0]!.rest!.height).toBeCloseTo(estimateHeight(1.5, 1, o));
  });
});

describe('visibleBlocks', () => {
  const list = items('a', 300);
  const l = layoutTimeline(
    [
      month('2024-03', list),
      month('2024-02', [], { status: 'idle', photos: 30, ratio: 40 }),
      month('2024-01', items('c', 5)),
    ],
    o,
  );

  it('keeps only the rows near the screen', () => {
    const [block, ...others] = visibleBlocks(l, 1000, 1600);
    expect(others).toEqual([]);
    expect(block!.rows.length).toBeGreaterThan(2);
    expect(block!.rows.length).toBeLessThan(7);
    for (const row of block!.rows) {
      expect(row.top).toBeLessThanOrEqual(1600);
      expect(row.top + row.height).toBeGreaterThanOrEqual(1000);
    }
    expect(block!.height).toBe(l.blocks[0]!.height);
  });

  it('gives a month that is not loaded with its placeholder', () => {
    const [idle] = visibleBlocks(l, l.blocks[1]!.top + 60, l.blocks[1]!.top + 70);
    expect(idle).toMatchObject({ month: '2024-02', rows: [] });
    expect(idle!.rest).not.toBeNull();
  });

  it('adds the row that holds the focus, wherever it is', () => {
    const [block] = visibleBlocks(l, 5000, 5600, 'a0');
    const [plain] = visibleBlocks(l, 5000, 5600);
    expect(block!.rows[0]!.index).toBe(0);
    expect(block!.rows.slice(1)).toEqual(plain!.rows);
    const last = l.blocks[2]!;
    const far = visibleBlocks(l, 0, 100, 'c0');
    expect(far.map((b) => b.month)).toEqual(['2024-03', '2024-01']);
    expect(far[1]!.rows).toEqual([last.rows[0]]);
    // Already on the screen: nothing twice.
    expect(visibleBlocks(l, 0, 300, 'a0')).toEqual(visibleBlocks(l, 0, 300));
  });

  it('finds the row of an item', () => {
    expect(findRow(l, 'c0')).toBe(l.blocks[2]!.rows[0]);
    expect(findRow(l, 'nobody')).toBeNull();
  });
});

describe('places', () => {
  const l = layoutTimeline([month('2024-03', items('a', 40)), month('2024-02', items('b', 40))], o);

  it('goes from a position to a place and back', () => {
    for (const top of [0, 30, 500, l.blocks[1]!.top, l.height - 1]) {
      expect(topOf(l, placeAt(l, top))).toBeCloseTo(top);
    }
    expect(placeAt(l, l.blocks[1]!.top)).toEqual({ index: 1, part: 0 });
  });

  it('stays within the archive', () => {
    expect(placeAt(l, -10)).toEqual({ index: 0, part: 0 });
    expect(placeAt(l, l.height + 10)).toEqual({ index: 1, part: 1 });
    expect(topOf(l, { index: 7, part: 0 })).toBeCloseTo(l.blocks[1]!.top);
    const none = layoutTimeline([], o);
    expect(placeAt(none, 10)).toEqual({ index: 0, part: 0 });
    expect(topOf(none, { index: 0, part: 0 })).toBe(0);
  });
});

describe('heldTop', () => {
  const march = month('2024-03', items('a', 40));
  const feb = month('2024-02', items('b', 40));
  const idle = month('2024-03', [], { status: 'idle', photos: 40, ratio: 90 });

  it('stays at the very top, so a new photo there is seen', () => {
    const after = layoutTimeline([month('2024-04', items('n', 3)), march], o);
    expect(heldTop(layoutTimeline([march], o), 0, after)).toBe(0);
  });

  it('follows the first visible tile when a month above changes its height', () => {
    const before = layoutTimeline([idle, feb], o);
    const after = layoutTimeline([march, feb], o);
    const row = before.blocks[1]!.rows[2]!;
    const moved = after.blocks[1]!.rows[2]!.top - row.top;
    expect(moved).not.toBe(0);
    expect(heldTop(before, row.top + 30, after)).toBeCloseTo(row.top + 30 + moved);
  });

  it('follows the tile to its new row when the tile size changes', () => {
    const before = layoutTimeline([march, feb], o);
    const after = layoutTimeline([march, feb], { ...o, rowHeight: 300 });
    const row = before.blocks[1]!.rows[2]!;
    const now = findRow(after, row.tiles[0]!.item.id)!;
    expect(heldTop(before, row.top + row.height / 2, after)).toBeCloseTo(now.top + now.height / 2);
  });

  it('takes the next tile when the first one is gone', () => {
    const before = layoutTimeline([march], o);
    const row = before.blocks[0]!.rows[2]!;
    const left = march.items.filter((item) => item.id !== row.tiles[0]!.item.id);
    const after = layoutTimeline([month('2024-03', left)], o);
    const now = findRow(after, row.tiles[1]!.item.id)!;
    expect(heldTop(before, row.top, after)).toBeCloseTo(now.top);
  });

  it('keeps the part of a month over placeholders, and the place within a heading', () => {
    const older = { month: '2024-01' };
    const before = layoutTimeline([feb, { ...idle, ...older }], o);
    const after = layoutTimeline([feb, { ...march, ...older }], o);
    const block = before.blocks[1]!;
    const now = after.blocks[1]!;
    const body = (part: number, b: { top: number; height: number }) =>
      b.top + 50 + part * (b.height - 50);
    expect(heldTop(before, body(0.5, block), after)).toBeCloseTo(body(0.5, now));
    expect(heldTop(before, block.top + 20, after)).toBeCloseTo(now.top + 20);
  });

  it('goes to the next older month when the month is gone', () => {
    const before = layoutTimeline(
      [march, idle, feb].map((m, i) => ({ ...m, month: `2024-0${9 - i}` })),
      o,
    );
    const after = layoutTimeline(
      [march, feb].map((m, i) => ({ ...m, month: `2024-0${9 - 2 * i}` })),
      o,
    );
    expect(heldTop(before, before.blocks[1]!.top + 100, after)).toBeCloseTo(after.blocks[1]!.top);
  });

  it('is 0 in an empty archive', () => {
    expect(heldTop(layoutTimeline([march], o), 500, layoutTimeline([], o))).toBe(0);
  });
});
