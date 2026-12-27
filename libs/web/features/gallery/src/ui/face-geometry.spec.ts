import { describe, expect, it } from 'vitest';
import { type Place, arrange, boxOf, fitPicture } from './face-geometry';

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
  const NAME = 1;
  const MAYBE = 2;
  const NOBODY = 3;
  /** A frame of 40 by 40 with a label of 80 by 20 under it, or over it. */
  const at = (id: string, left: number, top: number, rank: number) => {
    const label = { left: left - 20, width: 80, height: 20 };
    return {
      ...{ id, rank, frame: { left, top, width: 40, height: 40 } },
      spots: [
        { ...label, top: top + 40 },
        { ...label, top: top - 20 },
      ].slice(0, rank <= NAME ? 2 : 1),
    };
  };
  const spots = (...faces: ReturnType<typeof at>[]) => Object.fromEntries(arrange(faces));

  it('stand where there is room, a name before a question', () => {
    expect(spots(at('a', 0, 0, NOBODY), at('b', 100, 0, NAME))).toEqual({ a: 0, b: 0 });
    expect(spots(at('a', 0, 0, NOBODY), at('b', 50, 0, NAME))).toEqual({ b: 0 });
    expect(spots(at('a', 0, 0, NOBODY), at('b', 50, 0, MAYBE))).toEqual({ b: 0 });
    // One that is not shown takes nobody's room.
    expect(spots(at('a', 0, 0, NAME), at('b', 50, 0, MAYBE), at('c', 100, 0, NOBODY))).toEqual({
      ...{ a: 0, c: 0 },
    });
  });

  it('a name goes over its frame when there is no room under it', () => {
    expect(spots(at('a', 0, 0, NAME), at('b', 50, 0, NAME))).toEqual({ a: 0, b: 1 });
    // Also where a question would stand.
    expect(spots(at('a', 0, 100, NAME), at('b', 50, 100, NAME), at('c', 60, 40, NOBODY))).toEqual({
      a: 0,
      b: 1,
    });
  });

  it('the selected one always shows, and others make room', () => {
    expect(spots(at('a', 0, 0, NAME), at('b', 50, 0, 0))).toEqual({ a: 1, b: 0 });
  });

  it('nobody is asked about while a name finds no room', () => {
    const names = [at('a', 0, 0, NAME), at('b', 30, 0, NAME), at('c', 60, 0, NAME)];
    const questions = [at('d', 500, 0, MAYBE), at('e', 700, 0, NOBODY)];
    expect(spots(...names, ...questions)).toEqual({ a: 0, b: 1 });
    // Unless it is the one selected.
    expect(spots(...names, ...questions, at('f', 900, 0, 0))).toEqual({ a: 0, b: 1, f: 0 });
  });

  it('only a name may lie on somebody else’s face', () => {
    expect(spots(at('a', 0, 0, NOBODY), at('b', 0, 50, NAME))).toEqual({ b: 0 });
    expect(spots(at('a', 0, 0, NAME), at('b', 0, 50, NOBODY))).toEqual({ a: 0, b: 0 });
  });
});
