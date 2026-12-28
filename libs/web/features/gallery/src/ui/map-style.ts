import type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  StyleSpecification,
} from 'maplibre-gl';

/** The design tokens the map is drawn with, without `--map-`. */
export const MAP_COLORS = [
  'land',
  'green',
  'water',
  'road',
  'road-major',
  'boundary',
  'label',
  'halo',
] as const;
export type MapColor = (typeof MAP_COLORS)[number];
export type MapStyle = StyleSpecification;

const SOURCE = 'world';
const GREEN = {
  landcover: ['forest', 'grassland', 'scrub'],
  landuse: ['forest', 'wood', 'park', 'national_park', 'nature_reserve', 'grass', 'cemetery'],
};

const kind = (...kinds: string[]): ExpressionSpecification => [
  'in',
  ['get', 'kind'],
  ['literal', kinds],
];
/** Grows from one size to another between two zooms. */
const between = (
  from: readonly [zoom: number, size: number],
  to: readonly [zoom: number, size: number],
): ExpressionSpecification => ['interpolate', ['exponential', 1.5], ['zoom'], ...from, ...to];

/**
 * How the world is drawn: our own few layers over the tiles of Protomaps (version 4), without
 * icons. With no `glyphs` the letters come from the page's own fonts, so nothing is fetched but
 * the file at `url`. `size` is that of small text.
 */
export function mapStyle(
  colors: Record<MapColor, string>,
  lang: 'en' | 'ru',
  font: string,
  url: string,
  size = 12,
): MapStyle {
  const layer = { source: SOURCE };
  const names = (
    id: string,
    filter: FilterSpecification,
    scale: number,
    zooms: { minzoom?: number; maxzoom?: number },
  ): LayerSpecification => ({
    ...{ ...layer, id, type: 'symbol', 'source-layer': 'places', filter, ...zooms },
    layout: {
      'text-field': ['coalesce', ['get', `name:${lang}`], ['get', 'name']],
      'text-font': [font],
      'text-size': size * scale,
      'text-max-width': 8,
      'text-padding': 6,
      // The tiles say from which zoom on a place matters: the sooner, the larger.
      'symbol-sort-key': ['coalesce', ['get', 'min_zoom'], 20],
    },
    paint: {
      'text-color': colors.label,
      'text-halo-color': colors.halo,
      'text-halo-width': 1.5,
    },
  });
  const road = (
    id: string,
    kinds: string[],
    color: string,
    width: ExpressionSpecification,
    minzoom: number,
  ): LayerSpecification => ({
    ...{ ...layer, id, type: 'line', 'source-layer': 'roads', filter: kind(...kinds), minzoom },
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-width': width },
  });
  const green = (id: keyof typeof GREEN): LayerSpecification => ({
    ...{ ...layer, id, type: 'fill', 'source-layer': id, filter: kind(...GREEN[id]) },
    paint: { 'fill-color': colors.green },
  });
  const border = (id: string, of: string, dash: number[], width: number): LayerSpecification => ({
    ...{ ...layer, id, type: 'line', 'source-layer': 'boundaries', filter: kind(of) },
    paint: { 'line-color': colors.boundary, 'line-width': width, 'line-dasharray': dash },
  });

  return {
    version: 8,
    sources: { [SOURCE]: { type: 'vector', url: `pmtiles://${url}` } },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': colors.water } },
      {
        ...{ ...layer, id: 'earth', type: 'fill', 'source-layer': 'earth' },
        paint: { 'fill-color': colors.land },
      },
      green('landcover'),
      green('landuse'),
      {
        ...{ ...layer, id: 'water', type: 'fill', 'source-layer': 'water' },
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': colors.water },
      },
      {
        ...{ ...layer, id: 'rivers', type: 'line', 'source-layer': 'water' },
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: { 'line-color': colors.water, 'line-width': between([8, 0.75], [16, 6]) },
      },
      road('roads-minor', ['minor_road'], colors.road, between([12, 0.5], [18, 14]), 11),
      road('roads-major', ['major_road'], colors['road-major'], between([7, 0.5], [18, 18]), 7),
      road('roads-highway', ['highway'], colors['road-major'], between([5, 0.75], [18, 24]), 5),
      border('boundaries-region', 'region', [2, 2], 0.75),
      border('boundaries-country', 'country', [1], 1.25),
      names('towns', ['all', kind('locality'), ['!=', ['get', 'kind_detail'], 'city']], 1, {
        minzoom: 7,
      }),
      names('cities', ['all', kind('locality'), ['==', ['get', 'kind_detail'], 'city']], 1.1, {
        minzoom: 4,
      }),
      names('regions', kind('region'), 1, { minzoom: 5, maxzoom: 9 }),
      names('countries', kind('country'), 1.2, { maxzoom: 8 }),
    ],
  };
}
