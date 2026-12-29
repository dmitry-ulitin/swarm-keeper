import { MAX_LEVEL, cellsText } from '../assets/index.js';
import { latitudeOf, longitudeOf } from './bounds.js';

/** The photos of one cell of the map's grid. */
export interface Cell {
  x: number;
  y: number;
  count: number;
  /** The average of their places, in cells of the finest grid. */
  x24: number;
  y24: number;
  /** The newest of them with a preview, and when it was taken, to compare; null: none has one. */
  assetId: string | null;
  newest: string | null;
}

export interface Circle {
  /** Its cells as the timeline's `place` takes them: they find exactly its photos. */
  place: string;
  latitude: number;
  longitude: number;
  count: number;
  assetId: string | null;
}

/** Circles nearer to each other than this, center to center, are one. */
export const MERGE_PX = 56;
/** The cells of the circles at a zoom are 64 px a side: the world is 512 px wide at zoom 0. */
export const levelAt = (zoom: number) => zoom + 3;

const NEIGHBORS = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => ({ dx, dy })));

/**
 * The circles of a map at a whole zoom. Photos of two cells may stand side by side at their edge,
 * so the cells are taken from the one with the most photos down, and each takes in those around it
 * whose photos are nearer than `MERGE_PX`. It stays where its own photos are: then no two circles
 * end up nearer than that, as anything so near lies in a cell next to it.
 */
export function toCircles(cells: readonly Cell[], zoom: number): Circle[] {
  const level = levelAt(zoom);
  const side = 2 ** level;
  const near = (MERGE_PX / 64) * 2 ** (MAX_LEVEL - level);
  const key = (x: number, y: number) => x * side + y;
  const free = new Map(cells.map((cell) => [key(cell.x, cell.y), cell]));
  const circles: Circle[] = [];
  const largestFirst = [...cells].sort((a, b) => b.count - a.count || a.x - b.x || a.y - b.y);
  for (const own of largestFirst) {
    if (!free.has(key(own.x, own.y))) continue;
    const taken: Cell[] = [];
    for (const { dx, dy } of NEIGHBORS) {
      // The first column is next to the last one; there is nothing beyond the first and last row.
      const cell = free.get(key((own.x + dx + side) % side, own.y + dy));
      if (!cell || cell.y !== own.y + dy) continue;
      const across = Math.abs(cell.x24 - own.x24);
      const apart = Math.hypot(Math.min(across, 2 ** MAX_LEVEL - across), cell.y24 - own.y24);
      if (cell !== own && apart >= near) continue;
      taken.push(cell);
      free.delete(key(cell.x, cell.y));
    }
    circles.push({
      place: cellsText({ level, cells: taken }),
      latitude: latitudeOf(own.y24),
      longitude: longitudeOf(own.x24),
      count: taken.reduce((sum, { count }) => sum + count, 0),
      assetId: newestOf(taken),
    });
  }
  return circles;
}

function newestOf(cells: readonly Cell[]): string | null {
  let found: Cell | null = null;
  for (const cell of cells) {
    if (cell.newest === null || cell.assetId === null) continue;
    if (found === null || later(cell, found)) found = cell;
  }
  return found?.assetId ?? null;
}

/** In the order of the timeline: by time, then by id. */
const later = (a: Cell, b: Cell) =>
  a.newest === b.newest ? a.assetId! > b.assetId! : a.newest! > b.newest!;
