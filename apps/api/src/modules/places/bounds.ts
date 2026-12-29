/** The width and height of the map's finest grid, that of `photo_meta.x24` and `y24`. */
export const WORLD = 2 ** 24;

/** A part of the map in degrees; `west` > `east`: it goes over the 180th meridian. */
export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/**
 * The narrowest span that holds all these columns of the grid, over the 180th meridian when that
 * is narrower (`west` > `east`): what is left without the widest gap between two neighbors.
 * `sorted` has at least one, from the west.
 */
export function tightest(sorted: readonly number[]): { west: number; east: number } {
  const [first, last] = [sorted[0]!, sorted.at(-1)!];
  let span = { west: first, east: last };
  let widest = first + WORLD - last;
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i]! - sorted[i - 1]!;
    if (gap > widest) {
      widest = gap;
      span = { west: sorted[i]!, east: sorted[i - 1]! };
    }
  }
  return span;
}

/** The middle of a column of the grid, or of an average of columns. */
export const longitudeOf = (x24: number) => ((x24 + 0.5) / WORLD) * 360 - 180;

export const latitudeOf = (y24: number) =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y24 + 0.5)) / WORLD))) * 180) / Math.PI;

/** The column that holds a longitude, 180 being in the last one. */
export const columnOf = (longitude: number) =>
  Math.min(Math.floor(((longitude + 180) / 360) * WORLD), WORLD - 1);

/** The row that holds a latitude; those near the poles are in the first and the last one. */
export function rowOf(latitude: number): number {
  const sin = Math.sin((latitude * Math.PI) / 180);
  const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  return Math.floor(Math.min(Math.max(y * WORLD, 0), WORLD - 1));
}
