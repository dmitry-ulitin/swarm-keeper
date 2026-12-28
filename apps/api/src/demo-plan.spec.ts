import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type DemoItem, SHAPES, demoPlan } from './demo-plan.js';

/** Of the plan as it was before it had `keys`. */
function digestWithout(...keys: string[]): string {
  const rest = JSON.stringify(demoPlan(5000), (key, value: unknown) =>
    keys.includes(key) ? undefined : value,
  );
  return createHash('sha256').update(rest).digest('hex').slice(0, 16);
}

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

  it('mixes private and family photos, other people’s, and upload times', () => {
    const plan = demoPlan(50_000);
    const share = (test: (item: DemoItem) => boolean) => plan.filter(test).length / plan.length;
    expect(share((item) => item.family)).toBeCloseTo(0.4, 1);
    expect(share((item) => item.others)).toBeCloseTo(0.1, 1);
    expect(plan.every((item) => item.family || !item.others)).toBe(true);
    expect(share((item) => item.uploadedDaysAgo < 1)).toBeCloseTo(0.01, 2);
    expect(share((item) => item.uploadedDaysAgo < 30)).toBeCloseTo(0.05, 2);
    // An import holds photos of many years.
    const fresh = plan.filter((item) => item.uploadedDaysAgo < 1);
    expect(new Set(fresh.map((item) => item.takenAtLocal.slice(0, 4))).size).toBeGreaterThan(10);
  });

  it('marks 4% as favorites, over many years, and leaves the rest as it was', () => {
    const plan = demoPlan(50_000);
    const favorites = plan.filter((item) => item.favorite);
    expect(favorites.length / plan.length).toBeCloseTo(0.04, 2);
    expect(new Set(favorites.map((item) => item.takenAtLocal.slice(0, 4))).size).toBeGreaterThan(
      20,
    );
    expect(digestWithout('favorite', 'tags', 'description', 'place')).toBe('a7604bd408696bf8');
  });

  it('tags 35% with one to three of 30 tags and describes 10%, and leaves the rest as it was', () => {
    const plan = demoPlan(50_000);
    const tagged = plan.filter((item) => item.tags.length > 0);
    expect(tagged.length / plan.length).toBeCloseTo(0.35, 1);
    expect(new Set(tagged.map((item) => item.tags.length))).toEqual(new Set([1, 2, 3]));
    expect(tagged.every((item) => new Set(item.tags).size === item.tags.length)).toBe(true);
    const counts = new Map<string, number>();
    for (const tag of plan.flatMap((item) => item.tags)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    expect(counts.size).toBe(30);
    // As people tag: a few tags on a lot, many on a little.
    expect(Math.max(...counts.values())).toBeGreaterThan(5 * Math.min(...counts.values()));
    const described = plan.filter((item) => item.description);
    expect(described.length / plan.length).toBeCloseTo(0.1, 1);
    expect(digestWithout('tags', 'description', 'place')).toBe('0f4f5ae0a6a9d353');
  });

  it('gives 80% a place, a burst together, around 300 towns and most around one', () => {
    const plan = demoPlan(50_000);
    const placed = plan.flatMap((item) => (item.place ? [item.place] : []));
    expect(placed.length / plan.length).toBeCloseTo(0.8, 1);
    for (const { latitude, longitude } of placed) {
      expect(Math.abs(latitude)).toBeLessThan(75);
      expect(Math.abs(longitude)).toBeLessThan(180);
    }
    const home = placed.filter(
      ({ latitude, longitude }) => Math.abs(latitude - 55.75) < 1 && Math.abs(longitude - 37.6) < 1,
    );
    expect(home.length / placed.length).toBeCloseTo(1 / 3, 1);
    const degrees = placed.map(({ latitude, longitude }) => [latitude, longitude].map(Math.round));
    const around = new Set(degrees.map(String)).size;
    expect(around).toBeGreaterThan(200);
    expect(around).toBeLessThan(900);
    // Taken within minutes of each other, they are within a walk of each other.
    const far = plan.filter(({ place, takenAtLocal }, i) => {
      const before = plan[i - 1];
      if (!before?.place || before.takenAtLocal.slice(0, 13) !== takenAtLocal.slice(0, 13))
        return false;
      return !place || Math.abs(place.latitude - before.place.latitude) > 0.05;
    });
    expect(far.length / plan.length).toBeLessThan(0.02);
    expect(digestWithout('place')).toBe('623c1641e804ba21');
  });
});
