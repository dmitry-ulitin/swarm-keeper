import { MAX_LEVEL, invalid } from '../assets/index.js';
import { type Bounds, WORLD, columnOf, rowOf } from './bounds.js';
import { levelAt } from './circles.js';

export type AreaQuery = Partial<Record<keyof Bounds | 'zoom', unknown>>;

export const MAX_ZOOM = 18;
/** Far more than a screen has, however large: the whole world down to zoom 4. */
export const MAX_AREA_CELLS = 20_000;
const NUMBER = /^-?\d{1,3}(\.\d{1,20})?$/;

/** The part of the map asked about, in cells of the finest grid; two spans over the 180th meridian. */
export interface Area {
  zoom: number;
  level: number;
  columns: { from: number; to: number }[];
  rows: { from: number; to: number };
}

function degrees(query: AreaQuery, field: keyof Bounds, limit: number): number {
  const value = query[field];
  if (typeof value !== 'string' || !NUMBER.test(value)) throw invalid(field);
  const number = Number(value);
  if (Math.abs(number) > limit) throw invalid(field);
  return number;
}

/**
 * Reads the part of the map and its zoom. It is widened to whole cells and by one more on every
 * side, so that the circles at its edge are those a map moved a little would have.
 */
export function parseArea(query: AreaQuery): Area {
  const [west, east] = [degrees(query, 'west', 180), degrees(query, 'east', 180)];
  const [south, north] = [degrees(query, 'south', 90), degrees(query, 'north', 90)];
  if (south > north) throw invalid('south');
  if (typeof query.zoom !== 'string' || !/^\d{1,2}$/.test(query.zoom)) throw invalid('zoom');
  const zoom = Number(query.zoom);
  if (zoom > MAX_ZOOM) throw invalid('zoom');

  const level = levelAt(zoom);
  const side = 2 ** level;
  const size = 2 ** (MAX_LEVEL - level);
  const cell = (at: number) => Math.floor(at / size);
  const top = Math.max(cell(rowOf(north)) - 1, 0);
  const bottom = Math.min(cell(rowOf(south)) + 1, side - 1);
  const first = cell(columnOf(west)) - 1;
  const width = cell(columnOf(east)) + (west > east ? side : 0) + 1 - first + 1;
  if (Math.min(width, side) * (bottom - top + 1) > MAX_AREA_CELLS) throw invalid('zoom');

  const rows = { from: top * size, to: (bottom + 1) * size - 1 };
  if (width >= side) return { zoom, level, columns: [{ from: 0, to: WORLD - 1 }], rows };
  const from = ((first + side) % side) * size;
  const to = from + width * size - 1;
  const columns =
    to < WORLD
      ? [{ from, to }]
      : [
          { from, to: WORLD - 1 },
          { from: 0, to: to - WORLD },
        ];
  return { zoom, level, columns, rows };
}
