import { describe, expect, it } from 'vitest';
import { type Place, boxOf, crowded, fitPicture } from './face-geometry';

const rounded = (place: Place) => ({
  ...{ left: Math.round(place.left), top: Math.round(place.top) },
  ...{ width: Math.round(place.width), height: Math.round(place.height) },
});

describe('the picture in its stage', () => {
  it('a landscape one has bands above and below, a portrait one beside', () => {
    expect(fitPicture({ width: 600, height: 600 }, { width: 3000, height: 2000 })).toEqual({
      ...{ left: 0, top: 100, width: 600, height: 400 },
    });
    expect(fitPicture({ width: 600, height: 600 }, { width: 2000, height: 4000 })).toEqual({
      ...{ left: 150, top: 0, width: 300, height: 600 },
    });
  });

  it('a panorama, and one smaller than the stage, which is shown larger', () => {
    expect(
      rounded(fitPicture({ width: 1000, height: 600 }, { width: 8000, height: 1000 })),
    ).toEqual({ left: 0, top: 238, width: 1000, height: 125 });
    expect(fitPicture({ width: 600, height: 600 }, { width: 30, height: 20 })).toEqual({
      ...{ left: 0, top: 100, width: 600, height: 400 },
    });
  });
});

describe('a drawn frame', () => {
  const picture = { left: 0, top: 100, width: 600, height: 400 };
  const corners = [
    [60, 140],
    [180, 300],
  ] as const;

  it('is the same whichever corner it began at', () => {
    const [[l, t], [r, b]] = corners;
    const expected = boxOf({ x: l, y: t }, { x: r, y: b }, picture)!;
    expect(expected.x).toBeCloseTo(0.1);
    expect(expected.y).toBeCloseTo(0.1);
    expect(expected.w).toBeCloseTo(0.2);
    expect(expected.h).toBeCloseTo(0.4);
    for (const [from, to] of [
      [
        [r, b],
        [l, t],
      ],
      [
        [r, t],
        [l, b],
      ],
      [
        [l, b],
        [r, t],
      ],
    ] as const) {
      expect(boxOf({ x: from[0], y: from[1] }, { x: to[0], y: to[1] }, picture)).toEqual(expected);
    }
  });

  it('ends at the edge of the picture', () => {
    const box = boxOf({ x: 540, y: 460 }, { x: 900, y: 900 }, picture)!;
    expect(box.x + box.w).toBe(1);
    expect(box.y + box.h).toBe(1);
    expect(boxOf({ x: 100, y: 200 }, { x: -50, y: 0 }, picture)).toMatchObject({ x: 0, y: 0 });
  });
});

describe('labels in a crowd', () => {
  /** A frame of 40 by 40 with a label of 80 by 20 under it. */
  const at = (id: string, left: number, top: number, rank: number) => ({
    ...{ id, rank, frame: { left, top, width: 40, height: 40 } },
    label: { left: left - 20, top: top + 40, width: 80, height: 20 },
  });

  it('stand where there is room, a name before a question', () => {
    expect(crowded([at('a', 0, 0, 3), at('b', 100, 0, 1)])).toEqual(new Set());
    expect(crowded([at('a', 0, 0, 3), at('b', 50, 0, 1)])).toEqual(new Set(['a']));
    // The selected one goes before a name.
    expect(crowded([at('a', 0, 0, 0), at('b', 50, 0, 1)])).toEqual(new Set(['b']));
    // One that is not shown takes nobody's room.
    expect(crowded([at('a', 0, 0, 1), at('b', 50, 0, 2), at('c', 100, 0, 3)])).toEqual(
      new Set(['b']),
    );
  });

  it('only a name may lie on somebody else’s face', () => {
    expect(crowded([at('a', 0, 0, 3), at('b', 0, 50, 1)])).toEqual(new Set(['a']));
    expect(crowded([at('a', 0, 0, 1), at('b', 0, 50, 3)])).toEqual(new Set());
  });
});
