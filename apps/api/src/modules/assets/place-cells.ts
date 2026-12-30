import { type RawBuilder, sql } from 'kysely';

/**
 * A place on the map as a condition: a few cells of the map's grid of 2^level cells a side, where
 * `x` counts from the 180th meridian eastwards and `y` from the north. As text, in addresses and
 * answers: `12.2048.1361_2049.1361`, the level and the cells by x, then y.
 */
export interface Cells {
  level: number;
  cells: readonly { x: number; y: number }[];
}

/** The level of `x24` and `y24` in `photo_meta` and `asset_place`: cells of about two metres. */
export const MAX_LEVEL = 24;
/** A circle of the map takes in at most the cells around its own. */
export const MAX_CELLS = 9;

const TEXT = /^(\d{1,2})((?:[._]\d{1,8}\.\d{1,8})+)$/;

/** The cells of a text; null when `cellsText` never writes such a one. */
export function parseCells(text: string): Cells | null {
  const [, level, rest] = TEXT.exec(text) ?? [];
  if (level === undefined || rest === undefined) return null;
  const cells = rest
    .slice(1)
    .split('_')
    .map((cell) => {
      const [x, y] = cell.split('.').map(Number);
      return { x: x!, y: y! };
    });
  const read = { level: Number(level), cells };
  const side = 2 ** read.level;
  if (read.level > MAX_LEVEL || cells.length > MAX_CELLS) return null;
  if (cells.some(({ x, y }) => x >= side || y >= side)) return null;
  // One text for one place: in order, each cell once, numbers without zeros in front.
  const unique = new Set(cells.map(({ x, y }) => `${x}.${y}`));
  return unique.size === cells.length && cellsText(read) === text ? read : null;
}

export function cellsText({ level, cells }: Cells): string {
  const sorted = [...cells].sort((a, b) => a.x - b.x || a.y - b.y);
  return `${level}.${sorted.map(({ x, y }) => `${x}.${y}`).join('_')}`;
}

/** Whether the row of the table lies in one of the cells; ranges, for its index. */
export function inCells(
  { level, cells }: Cells,
  table: 'photo_meta' | 'asset_place',
): RawBuilder<boolean> {
  const [x24, y24] = [sql.ref(`${table}.x24`), sql.ref(`${table}.y24`)];
  const size = 2 ** (MAX_LEVEL - level);
  const inside = cells.map(
    ({ x, y }) => sql`(${x24} between ${x * size}::int and ${(x + 1) * size - 1}::int
      and ${y24} between ${y * size}::int and ${(y + 1) * size - 1}::int)`,
  );
  return sql<boolean>`(${sql.join(inside, sql` or `)})`;
}
