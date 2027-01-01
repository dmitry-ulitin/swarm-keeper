import { describe, expect, it } from 'vitest';
import { type Fractions, type Place, placeOf } from './picture-geometry';
import {
  WHOLE,
  type Zoom,
  bringIn,
  moveBy,
  outside,
  placeAt,
  rangeOf,
  turnScale,
  zoomAt,
} from './zoom-geometry';

const stage = { width: 1000, height: 600 };
/** Whole, it is 900 by 600, with bands of 50 beside it. */
const picture = { width: 3000, height: 2000 };
const range = rangeOf(stage, picture, picture, 1);
const middle = (scale: number): Zoom => ({ scale, x: 0.5, y: 0.5 });

const rounded = ({ left, top, width, height }: Place) => ({
  left: Math.round(left),
  top: Math.round(top),
  width: Math.round(width),
  height: Math.round(height),
});
const lies = (zoom: Zoom) => rounded(placeAt(stage, picture, zoom));

describe('how far a photo is enlarged', () => {
  it('100% is a pixel of the original on a pixel of the screen', () => {
    expect(range.full).toBeCloseTo(3000 / 900);
    expect(range.max).toBeCloseTo(6000 / 900);
    expect(rangeOf(stage, picture, picture, 2).max).toBeCloseTo(3000 / 900);
  });

  it('counts the pixels of the original, not of the preview', () => {
    const preview = { width: 1440, height: 960 };
    expect(rangeOf(stage, preview, picture, 1).full).toBeCloseTo(3000 / 900);
  });

  it('a small photo is still enlarged', () => {
    expect(rangeOf(stage, picture, { width: 300, height: 200 }, 1)).toEqual({ full: 1.5, max: 3 });
  });
});

describe('how large a photo is while it is turned on the screen', () => {
  it('as large as it will be: one that fills the stage gets smaller on its side', () => {
    const wide = { width: 1000, height: 500 };
    expect(turnScale(wide, { width: 2000, height: 1000 }, 90)).toBe(0.5);
    expect(turnScale(wide, { width: 2000, height: 1000 }, 270)).toBe(0.5);
    expect(turnScale(wide, { width: 1000, height: 2000 }, 450)).toBe(2);
  });

  it('the same in a square stage, and upside down', () => {
    expect(turnScale({ width: 1000, height: 1000 }, { width: 500, height: 250 }, 90)).toBe(1);
    expect(turnScale(stage, picture, 180)).toBe(1);
    expect(turnScale(stage, picture, 360)).toBe(1);
  });

  it('nothing is known of the stage or the picture yet', () => {
    expect(turnScale({ width: 0, height: 0 }, picture, 90)).toBe(1);
  });
});

describe('where an enlarged photo lies', () => {
  it('whole, as object-fit puts it', () => {
    expect(lies(WHOLE)).toEqual({ left: 50, top: 0, width: 900, height: 600 });
  });

  it('with its point in the middle of the stage', () => {
    expect(lies(middle(2))).toEqual({ left: -400, top: -300, width: 1800, height: 1200 });
  });

  it('a side larger than the stage always covers it', () => {
    expect(lies({ scale: 2, x: 0, y: 0 })).toMatchObject({ left: 0, top: 0 });
    expect(lies({ scale: 2, x: 1, y: 1 })).toMatchObject({ left: -800, top: -600 });
  });

  it('a smaller side is centered', () => {
    expect(lies({ scale: 1.1, x: 0, y: 0.5 })).toMatchObject({ left: 5, top: -30 });
  });
});

describe('zooming', () => {
  it('the point under the pointer stays there', () => {
    const zoom = zoomAt(stage, picture, WHOLE, 2, { x: 275, y: 150 }, range);
    expect(zoom.scale).toBe(2);
    expect(zoom.x).toBeCloseTo(0.375);
    expect(zoom.y).toBeCloseTo(0.375);
  });

  it('stays between the whole photo and the limit', () => {
    const at = { x: 0, y: 0 };
    expect(zoomAt(stage, picture, middle(2), 0.2, at, range)).toEqual(WHOLE);
    expect(zoomAt(stage, picture, middle(2), 99, at, range).scale).toBe(range.max);
  });
});

describe('moving', () => {
  it('goes with the drag', () => {
    const moved = moveBy(stage, picture, middle(2), { x: 100, y: 50 });
    expect(lies(moved)).toMatchObject({ left: -300, top: -250 });
  });

  it('a drag past the edge is not owed on the way back', () => {
    const edge = moveBy(stage, picture, middle(2), { x: 9999, y: 0 });
    expect(lies(edge).left).toBe(0);
    expect(lies(moveBy(stage, picture, edge, { x: -10, y: 0 })).left).toBe(-10);
  });
});

describe('a face to be seen', () => {
  const on = (zoom: Zoom, face: Fractions) =>
    !outside(placeOf(face, placeAt(stage, picture, zoom)), stage);

  it('is brought in when no part of it is', () => {
    const face = { x: 0.9, y: 0.9, w: 0.05, h: 0.05 };
    expect(on(middle(4), face)).toBe(false);
    const zoom = bringIn(stage, picture, middle(4), face);
    expect(on(zoom, face)).toBe(true);
    expect(zoom.scale).toBe(4);
  });

  it('moves nothing when some of it is', () => {
    const zoom = middle(4);
    expect(bringIn(stage, picture, zoom, { x: 0.45, y: 0.45, w: 0.1, h: 0.1 })).toBe(zoom);
  });
});

it('a stage without a size gives finite numbers', () => {
  const none = { width: 0, height: 0 };
  const numbers = [
    rangeOf(none, picture, picture, 1),
    placeAt(none, picture, middle(2)),
    zoomAt(none, picture, WHOLE, 2, { x: 0, y: 0 }, { full: 2, max: 4 }),
    moveBy(none, picture, middle(2), { x: 5, y: 5 }),
  ].flatMap((found) => Object.values(found));
  expect(numbers.filter((n) => !Number.isFinite(n))).toEqual([]);
});
