import { describe, expect, it } from 'vitest';
import { type Place, fitPicture } from './picture-geometry';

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
