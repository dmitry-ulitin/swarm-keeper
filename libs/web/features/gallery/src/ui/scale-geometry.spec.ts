import { describe, expect, it } from 'vitest';
import { type ScaleMonth, scaleAt, scaleGeometry, scaleTop } from './scale-geometry';

const month = (name: string, photos: number, videos = 0): ScaleMonth => ({
  month: name,
  photos,
  videos,
});

describe('scaleGeometry', () => {
  it('gives every year room for its label and shares the rest by photos', () => {
    const g = scaleGeometry(
      [month('2026-07', 800, 100), month('2025-07', 90), month('1978-07', 10)],
      300,
      14,
    );
    const heights = [14 + 258 * 0.9, 14 + 258 * 0.09, 14 + 258 * 0.01];
    expect(g.years.map((y) => y.year)).toEqual(['2026', '2025', '1978']);
    g.years.forEach((y, i) => expect(y.height).toBeCloseTo(heights[i]!));
    expect(g.years.map((y) => y.label)).toEqual([true, true, true]);
    expect(g.years[2]!.top + g.years[2]!.height).toBeCloseTo(300);
  });

  it('shares a year between its months by photos', () => {
    const g = scaleGeometry([month('2026-07', 30), month('2026-01', 10)], 200, 14);
    expect(g.months.map((m) => m.height)).toEqual([150, 50]);
    expect(g.months[1]!.top).toBe(150);
  });

  it('years share the height when their labels do not fit', () => {
    const months = Array.from({ length: 60 }, (_, i) => month(`${2026 - i}-07`, i === 0 ? 900 : 3));
    const g = scaleGeometry(months, 300, 14);
    for (const year of g.years) expect(year.height).toBeCloseTo(5);
    const labels = g.years.filter((y) => y.label).map((y) => y.top);
    expect(labels[0]).toBe(0);
    expect(labels.length).toBeGreaterThan(15);
    labels.slice(1).forEach((top, i) => expect(top - labels[i]!).toBeGreaterThanOrEqual(14));
    expect(labels.at(-1)! + 14).toBeLessThanOrEqual(300);
  });

  it('marks the months that have room, away from the labels', () => {
    const g = scaleGeometry(
      [month('2026-09', 50), month('2026-08', 1), month('2026-07', 50), month('2025-07', 5)],
      400,
      14,
    );
    expect(g.months.map((m) => m.tick)).toEqual([false, false, true, false]);
    const crowded = scaleGeometry([month('2026-09', 1), month('2026-08', 99)], 400, 14);
    // Too close to the year's own label.
    expect(crowded.months[1]!.tick).toBe(false);
  });

  it('keeps years far apart, whatever a camera clock said', () => {
    const g = scaleGeometry([month('2099-12', 1), month('1904-01', 1)], 300, 14);
    expect(g.years).toMatchObject([
      { year: '2099', label: true },
      { year: '1904', label: true },
    ]);
  });

  it('does not lose a month whose photos have just been deleted', () => {
    const g = scaleGeometry([month('2026-07', 0), month('2025-07', 0)], 100, 14);
    expect(g.months.every((m) => m.height > 0)).toBe(true);
  });
});

describe('a position on the scale', () => {
  const g = scaleGeometry(
    [month('2026-07', 30), month('2026-01', 10), month('1978-07', 1)],
    200,
    14,
  );

  it('goes to a month and back', () => {
    for (const y of [0, 10, 100, 199]) expect(scaleTop(g, scaleAt(g, y))).toBeCloseTo(y);
    expect(scaleAt(g, g.months[1]!.top)).toEqual({ index: 1, part: 0 });
  });

  it('stays on the scale', () => {
    expect(scaleAt(g, -5)).toEqual({ index: 0, part: 0 });
    expect(scaleAt(g, 999)).toEqual({ index: 2, part: 1 });
    expect(scaleTop(g, { index: 9, part: 0 })).toBeCloseTo(g.months[2]!.top);
    expect(scaleAt(scaleGeometry([], 200, 14), 50)).toEqual({ index: 0, part: 0 });
  });
});
