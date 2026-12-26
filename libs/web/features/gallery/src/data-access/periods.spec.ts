import { describe, expect, it } from 'vitest';
import { nearestPeriod, yearsOf } from './periods';

describe('yearsOf', () => {
  it('adds months up to years, newest first', () => {
    const years = yearsOf([
      { month: '2026-12', photos: 10, videos: 0, ratio: 15 },
      { month: '2026-03', photos: 2, videos: 1, ratio: 4 },
      { month: '1978-05', photos: 4, videos: 0, ratio: 6 },
    ]);
    expect(years).toEqual([
      {
        key: '2026',
        photos: 12,
        videos: 1,
        months: [
          { key: '2026-12', photos: 10, videos: 0 },
          { key: '2026-03', photos: 2, videos: 1 },
        ],
      },
      { key: '1978', photos: 4, videos: 0, months: [{ key: '1978-05', photos: 4, videos: 0 }] },
    ]);
  });
});

describe('nearestPeriod', () => {
  const months = ['2026-12', '2021-08', '2021-06', '1978-05'];

  it.each([
    ['2021-08', '2021-08'],
    ['2021-07', '2021-06'],
    ['2021', '2021-08'],
    ['2023', '2021-08'],
    ['1970', '1978-05'],
    ['2030-01', '2026-12'],
  ])('among months, %s is %s', (key, found) => {
    expect(nearestPeriod(months, key)).toBe(found);
  });

  it.each([
    ['2021-08', '2021'],
    ['2023-01', '2021'],
    ['2026', '2026'],
    ['1970-01', '2021'],
  ])('among years, %s is %s', (key, found) => {
    expect(nearestPeriod(['2026', '2021'], key)).toBe(found);
  });

  it('finds nothing among nothing', () => {
    expect(nearestPeriod([], '2021')).toBeNull();
  });
});
