import { describe, expect, it } from 'vitest';
import { alignment, overlap, thin, type Point } from './geometry.js';

const TEMPLATE: Point[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

describe('overlap', () => {
  it('is 1 for equal boxes and 0 for boxes apart', () => {
    const box = { x: 10, y: 10, w: 20, h: 30 };
    expect(overlap(box, { ...box })).toBeCloseTo(1);
    expect(overlap(box, { x: 100, y: 10, w: 20, h: 30 })).toBe(0);
    // Apart on both axes: two negative sides must not make a positive area.
    expect(overlap(box, { x: 100, y: 100, w: 20, h: 30 })).toBe(0);
  });

  it('is the common area over the covered one', () => {
    expect(overlap({ x: 0, y: 0, w: 2, h: 2 }, { x: 1, y: 0, w: 2, h: 2 })).toBeCloseTo(1 / 3);
  });
});

describe('thin', () => {
  const at = (x: number, score: number) => ({ box: { x, y: 0, w: 100, h: 100 }, score });

  it('keeps the better of two that overlap', () => {
    expect(thin([at(0, 0.7), at(10, 0.9)])).toEqual([at(10, 0.9)]);
  });

  it('keeps two that are apart, the best first', () => {
    expect(thin([at(0, 0.7), at(200, 0.9)])).toEqual([at(200, 0.9), at(0, 0.7)]);
  });

  it('takes another limit of overlap', () => {
    expect(thin([at(0, 0.7), at(10, 0.9)], 0.9)).toHaveLength(2);
  });
});

describe('alignment', () => {
  it('leaves the template where it is', () => {
    const { a, b, tx, ty } = alignment(TEMPLATE);
    expect(a).toBeCloseTo(1, 4);
    expect(b).toBeCloseTo(0, 4);
    expect(tx).toBeCloseTo(0, 4);
    expect(ty).toBeCloseTo(0, 4);
  });

  it('maps a doubled, shifted and turned face back onto the template', () => {
    for (const turn of [0, 0.3]) {
      const moved = TEMPLATE.map(([x, y]): Point => [
        2 * (Math.cos(turn) * x - Math.sin(turn) * y) + 10,
        2 * (Math.sin(turn) * x + Math.cos(turn) * y) + 20,
      ]);
      const { a, b, tx, ty } = alignment(moved);
      moved.forEach(([x, y], i) => {
        expect(a * x - b * y + tx).toBeCloseTo(TEMPLATE[i][0], 4);
        expect(b * x + a * y + ty).toBeCloseTo(TEMPLATE[i][1], 4);
      });
    }
  });
});
