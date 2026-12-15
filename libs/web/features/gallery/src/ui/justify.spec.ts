import { describe, expect, it } from 'vitest';
import { justify } from './justify';

const photo = (width: number | null, height: number | null) => ({ width, height });

describe('justify', () => {
  it('fills a row exactly once it reaches the container width', () => {
    const rows = justify(
      [photo(300, 200), photo(300, 200), photo(300, 200), photo(300, 200)],
      600,
      120,
      0,
    );
    expect(rows).toEqual([
      {
        height: 100,
        tiles: [
          { index: 0, width: 150 },
          { index: 1, width: 150 },
          { index: 2, width: 150 },
          { index: 3, width: 150 },
        ],
      },
    ]);
  });

  it('keeps the last row at rowHeight', () => {
    const rows = justify(
      Array.from({ length: 5 }, () => photo(300, 200)),
      600,
      120,
      0,
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual({ height: 120, tiles: [{ index: 4, width: 180 }] });
  });

  it('accounts for gaps', () => {
    const rows = justify([photo(100, 100), photo(100, 100)], 250, 120, 10);
    expect(rows).toEqual([
      {
        height: 120,
        tiles: [
          { index: 0, width: 120 },
          { index: 1, width: 120 },
        ],
      },
    ]);
  });

  it('treats missing dimensions as square and caps aspect ratio at 4', () => {
    const rows = justify([photo(null, null), photo(2000, 100)], 10_000, 100, 0);
    expect(rows[0]!.tiles.map((t) => t.width)).toEqual([100, 400]);
  });

  it('returns no rows for no items or no width', () => {
    expect(justify([], 600, 120, 0)).toEqual([]);
    expect(justify([photo(1, 1)], 0, 120, 0)).toEqual([]);
  });
});
