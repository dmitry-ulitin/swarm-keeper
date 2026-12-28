import { describe, expect, it } from 'vitest';
import { type Cell, MERGE_PX, toCircles } from './circles.js';

const ZOOM = 5;
const LEVEL = ZOOM + 3;
const SIZE = 2 ** (24 - LEVEL);

/** A cell with its photos around a point of it, in its own fractions. */
const cell = (
  x: number,
  y: number,
  count: number,
  at: Partial<Cell & { dx: number; dy: number }> = {},
): Cell => ({
  ...{ x, y, count },
  x24: (x + (at.dx ?? 0.5)) * SIZE,
  y24: (y + (at.dy ?? 0.5)) * SIZE,
  assetId: at.assetId === undefined ? `${x}-${y}` : at.assetId,
  newest: at.newest ?? '2024-01-01',
});
/** Where a circle is on the map, in pixels at the zoom. */
const pixels = ({ latitude, longitude }: { latitude: number; longitude: number }) => {
  const world = 512 * 2 ** ZOOM;
  const sin = Math.sin((latitude * Math.PI) / 180);
  return {
    x: ((longitude + 180) / 360) * world,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world,
  };
};
/** Numbers from 0 to 1, the same on every run (mulberry32). */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

describe('toCircles', () => {
  it('makes one circle of two cells whose photos meet at their edge', () => {
    const [one, ...rest] = toCircles(
      [cell(10, 20, 3, { dx: 0.95 }), cell(11, 20, 5, { dx: 0.05 })],
      ZOOM,
    );
    expect(rest).toEqual([]);
    expect(one).toMatchObject({ place: '8.10.20_11.20', count: 8 });
    // It stays where the most photos are.
    expect(pixels(one!).x).toBeCloseTo(11.05 * 64, 1);
  });

  it('leaves two cells apart whose photos are apart', () => {
    const circles = toCircles([cell(10, 20, 3), cell(11, 20, 5)], ZOOM);
    expect(circles.map(({ place }) => place)).toEqual(['8.11.20', '8.10.20']);
  });

  it('shows the newest photo of all its cells that has a preview', () => {
    const at = (assetId: string | null, newest: string | null, dx: number, x: number) => ({
      ...cell(x, 20, 1, { dx }),
      ...{ assetId, newest },
    });
    const newest = (cells: Cell[]) => toCircles(cells, ZOOM)[0]!.assetId;
    expect(newest([at('a', '2024', 0.9, 10), at('b', '2025', 0.1, 11)])).toBe('b');
    expect(newest([at('a', '2024', 0.9, 10), at(null, null, 0.1, 11)])).toBe('a');
    expect(newest([at(null, null, 0.9, 10), at(null, null, 0.1, 11)])).toBeNull();
  });

  it('never puts two circles over each other, and loses no photo', () => {
    const next = random(7);
    const cells = new Map<string, Cell>();
    while (cells.size < 1000) {
      const [x, y] = [100 + Math.floor(next() * 40), 100 + Math.floor(next() * 40)];
      const at = { dx: next(), dy: next() };
      cells.set(`${x}.${y}`, cell(x, y, 1 + Math.floor(next() * 50), at));
    }
    const circles = toCircles([...cells.values()], ZOOM);
    const sum = (all: { count: number }[]) => all.reduce((total, one) => total + one.count, 0);
    expect(sum(circles)).toBe(sum([...cells.values()]));
    const points = circles.map(pixels);
    let nearest = Infinity;
    points.forEach((a, i) => {
      for (const b of points.slice(i + 1)) {
        nearest = Math.min(nearest, Math.hypot(a.x - b.x, a.y - b.y));
      }
    });
    expect(nearest).toBeGreaterThanOrEqual(MERGE_PX - 0.01);
    // Every cell belongs to one circle, and a circle has at most the cells around its own.
    const all = circles.flatMap(({ place }) => place.slice(2).split('_'));
    expect(all.sort()).toEqual([...cells.keys()].sort());
    expect(Math.max(...circles.map(({ place }) => place.split('_').length))).toBeLessThanOrEqual(9);
  });

  it('is the same whatever the order of the cells', () => {
    const row = [0.9, 0.5, 0.1].map((dx, i) => cell(10 + i, 20, 4, { dx }));
    expect(toCircles([...row].reverse(), ZOOM)).toEqual(toCircles(row, ZOOM));
  });

  it('joins cells on both sides of the 180th meridian', () => {
    const circles = toCircles([cell(0, 100, 2, { dx: 0.1 }), cell(255, 100, 1, { dx: 0.9 })], ZOOM);
    expect(circles).toMatchObject([{ place: '8.0.100_255.100', count: 3 }]);
  });
});
