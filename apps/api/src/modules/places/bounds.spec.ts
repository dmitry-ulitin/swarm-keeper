import { describe, expect, it } from 'vitest';
import { WORLD, tightest } from './bounds.js';

const x = (longitude: number) => Math.floor(((longitude + 180) / 360) * WORLD);

describe('tightest', () => {
  it('is a point for one place', () => {
    expect(tightest([x(9)])).toEqual({ west: x(9), east: x(9) });
  });

  it('spans from the first to the last', () => {
    expect(tightest([x(-9), x(37), x(100)])).toEqual({ west: x(-9), east: x(100) });
  });

  it('goes over the 180th meridian when that is narrower', () => {
    // Fiji: 4 degrees, not 356.
    expect(tightest([x(-179), x(177), x(178)])).toEqual({ west: x(177), east: x(-179) });
  });

  it('does not go over it when nothing is gained', () => {
    expect(tightest([x(-180), x(0)])).toEqual({ west: x(-180), east: x(0) });
  });
});
