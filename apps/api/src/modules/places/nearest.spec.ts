import { describe, expect, it } from 'vitest';
import { type Town, TownIndex } from './nearest.js';

const town = (id: number, latitude: number, longitude: number, more: Partial<Town> = {}): Town => ({
  ...{ id, latitude, longitude, regionId: 10, countryId: 100 },
  ...more,
});
const NOTHING = { townId: null, regionId: null, countryId: null };

describe('TownIndex', () => {
  it('takes the nearest town, with its region and country', () => {
    const index = new TownIndex([
      town(1, 46.01078, 9.28465),
      town(2, 45.85589, 9.39704, { regionId: 11 }),
    ]);
    expect(index.name(46.0103, 9.2837)).toEqual({ townId: 1, regionId: 10, countryId: 100 });
    expect(index.name(45.9, 9.39)).toEqual({ townId: 2, regionId: 11, countryId: 100 });
  });

  it('measures over the ground: a degree of longitude is short in the north', () => {
    // 0.3 degrees east is 13 km here, 0.2 degrees north 22 km.
    const index = new TownIndex([town(1, 66.8, 20), town(2, 67, 20.3)]);
    expect(index.name(67, 20).townId).toBe(2);
  });

  it('names the region and the country alone when no town is within 25 km', () => {
    const index = new TownIndex([town(1, 46, 9), town(2, 46.5, 9.5)]);
    expect(index.name(46.24, 9.0)).toEqual({ townId: null, regionId: 10, countryId: 100 });
    expect(index.name(46.22, 9.0).townId).toBe(1);
  });

  it('leaves out, each by itself, what the towns within 100 km do not agree on', () => {
    const countries = new TownIndex([town(1, 46, 9), town(2, 46.6, 9, { countryId: 200 })]);
    expect(countries.name(46.3, 9)).toEqual({ townId: null, regionId: 10, countryId: null });
    const regions = new TownIndex([town(1, 46, 9), town(2, 46.6, 9, { regionId: null })]);
    expect(regions.name(46.3, 9)).toEqual({ townId: null, regionId: null, countryId: 100 });
  });

  it('knows nothing where there is no town within 100 km', () => {
    const index = new TownIndex([town(1, 46, 9)]);
    expect(index.name(46.95, 9)).toEqual(NOTHING);
    expect(index.name(30, -40)).toEqual(NOTHING);
    expect(new TownIndex([]).name(46, 9)).toEqual(NOTHING);
  });

  it('looks over the 180th meridian', () => {
    const index = new TownIndex([town(1, -17, 179.7), town(2, -17, -179.95)]);
    expect(index.name(-17, 179.99).townId).toBe(2);
    expect(index.name(-17, -180).townId).toBe(2);
    expect(index.name(-17, 180).townId).toBe(2);
  });

  it('looks around the poles', () => {
    const index = new TownIndex([town(1, 89.5, 0)]);
    // 56 km away over the pole.
    expect(index.name(89.99, 180)).toEqual({ townId: null, regionId: 10, countryId: 100 });
    expect(index.name(-89.9, 0)).toEqual(NOTHING);
    expect(index.name(90, 0).countryId).toBe(100);
  });
});
