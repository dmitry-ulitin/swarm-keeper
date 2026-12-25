import { describe, expect, it } from 'vitest';
import { SHAPES, demoPlan } from './demo-plan.js';

describe('demoPlan', () => {
  it('plans exactly as many as asked, the same every time', () => {
    for (const count of [0, 1, 37, 5000]) expect(demoPlan(count)).toHaveLength(count);
    expect(demoPlan(5000)).toEqual(demoPlan(5000));
  });

  it('covers 1978 to 2026 unevenly', () => {
    const plan = demoPlan(50_000);
    const years = new Map<string, number>();
    for (const { takenAtLocal } of plan) {
      expect(takenAtLocal).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
      const year = takenAtLocal.slice(0, 4);
      years.set(year, (years.get(year) ?? 0) + 1);
    }
    const names = [...years.keys()].sort();
    expect([names[0], names.at(-1)]).toEqual(['1978', '2026']);
    expect(names.length).toBeLessThanOrEqual(2026 - 1978 + 1 - 5);
    expect(Math.min(...years.values())).toBeGreaterThanOrEqual(5);
    expect(plan.filter((item) => item.takenAtLocal >= '2017').length).toBeGreaterThan(25_000);
  });

  it('uses every shape, and makes 2% videos', () => {
    const plan = demoPlan(50_000);
    expect(new Set(plan.map((item) => item.shape)).size).toBe(SHAPES.length);
    const videos = plan.filter((item) => item.video).length;
    expect(videos).toBeGreaterThan(800);
    expect(videos).toBeLessThan(1200);
  });
});
