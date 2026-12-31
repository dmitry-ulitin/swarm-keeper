import { describe, expect, it } from 'vitest';
import type { Box } from './face-place.js';
import { type Turn, between, editsOf, parseTurn, turnBox, turnOf } from './picture-edits.js';

const SIDES = ['x', 'y', 'w', 'h'] as const;
const same = (got: Box, expected: Box) => {
  for (const side of SIDES) expect(got[side]).toBeCloseTo(expected[side]);
};

describe('turnBox', () => {
  const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.2 };

  it.each([
    [0, box],
    [90, { x: 0.6, y: 0.1, w: 0.2, h: 0.3 }],
    [180, { x: 0.6, y: 0.6, w: 0.3, h: 0.2 }],
    [270, { x: 0.2, y: 0.6, w: 0.2, h: 0.3 }],
  ] as const)('turns a box by %i clockwise', (by, expected) => same(turnBox(box, by), expected));

  it('comes back after a full turn', () =>
    same(
      [1, 2, 3, 4].reduce<Box>((b) => turnBox(b, 90), box),
      box,
    ));

  it('keeps a box at the edge inside the picture', () => {
    for (const by of [90, 180, 270] as const) {
      const { x, y } = turnBox({ x: 0.7, y: 0.9, w: 0.3, h: 0.1 }, by);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('turns', () => {
  it('are stored as edits, no turn as none', () => {
    expect(editsOf(0)).toBeNull();
    expect(editsOf(270)).toEqual({ turn: 270 });
    expect(turnOf(null)).toBe(0);
    expect(turnOf({ turn: 180 })).toBe(180);
  });

  it.each([
    [0, 90, 90],
    [270, 90, 180],
    [90, 0, 270],
    [180, 180, 0],
  ] as [Turn, Turn, Turn][])('from %i to %i is %i', (from, to, by) =>
    expect(between(from, to)).toBe(by),
  );

  it('are asked for whole, by quarters', () => {
    expect(parseTurn({ turn: 0 })).toBe(0);
    expect(parseTurn({ turn: 270 })).toBe(270);
    for (const body of [{ turn: 45 }, { turn: 360 }, { turn: '90' }, { turn: null }, {}, null]) {
      expect(() => parseTurn(body)).toThrow(
        expect.objectContaining({
          response: { code: 'INVALID_REQUEST', params: { field: 'turn' } },
        }),
      );
    }
  });
});
