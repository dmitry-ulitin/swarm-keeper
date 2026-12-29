import { describe, expect, it } from 'vitest';
import { MAP_COLORS, type MapColor, mapStyle } from './map-style';

const colors = Object.fromEntries(MAP_COLORS.map((name) => [name, `rgb(1, 2, ${name.length})`]));
const style = (lang: 'en' | 'ru') =>
  mapStyle(
    colors as Record<MapColor, string>,
    lang,
    'Inter, sans-serif',
    '/api/v1/map/world.pmtiles',
  );

describe('mapStyle', () => {
  it('draws everything from one source of our own', () => {
    const made = style('en');
    expect(made.glyphs).toBeUndefined();
    expect(made.sprite).toBeUndefined();
    expect(Object.values(made.sources)).toEqual([
      { type: 'vector', url: 'pmtiles:///api/v1/map/world.pmtiles' },
    ]);
    expect(JSON.stringify(made)).not.toMatch(/https?:|[^/]\/\/[a-z]/);
  });

  it('has land, green, water, roads, boundaries and names', () => {
    const { layers } = style('en');
    expect(layers.map(({ id }) => id)).toEqual([
      ...['background', 'earth', 'landcover', 'landuse', 'water', 'rivers'],
      ...['roads-minor', 'roads-major', 'roads-highway', 'boundaries-region', 'boundaries-country'],
      ...['towns', 'cities', 'regions', 'countries'],
    ]);
    // Every color is one of ours.
    const used = JSON.stringify(layers).match(/rgb\([^)]*\)|#[0-9a-f]{3,8}/g)!;
    expect(new Set(used)).toEqual(new Set(Object.values(colors)));
  });

  it('names places in the language of the page, else as they are called there', () => {
    for (const lang of ['en', 'ru'] as const) {
      const named = style(lang).layers.filter(({ type }) => type === 'symbol');
      expect(named).toHaveLength(4);
      for (const { layout } of named) {
        expect(layout).toMatchObject({
          'text-field': ['coalesce', ['get', `name:${lang}`], ['get', 'name']],
          'text-font': ['Inter, sans-serif'],
        });
      }
    }
  });
});
