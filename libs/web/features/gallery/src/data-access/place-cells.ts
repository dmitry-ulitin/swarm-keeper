/**
 * Places of the map as the server writes them: `12.2048.1361_2049.1361`, a level of the map's
 * grid (2^level cells a side) and up to nine of its cells, by x, then y.
 */
const TEXT = /^(\d{1,2})((?:[._](?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7}))+)$/;
const MAX_LEVEL = 24;
const MAX_CELLS = 9;

interface Cells {
  level: number;
  cells: { x: number; y: number }[];
}

function parse(text: string): Cells | null {
  const [, level, rest] = TEXT.exec(text) ?? [];
  if (level === undefined || rest === undefined) return null;
  const cells = rest
    .slice(1)
    .split('_')
    .map((cell) => {
      const [x, y] = cell.split('.').map(Number);
      return { x: x!, y: y! };
    });
  const side = 2 ** Number(level);
  const known =
    String(Number(level)) === level &&
    side <= 2 ** MAX_LEVEL &&
    cells.length <= MAX_CELLS &&
    cells.every(({ x, y }) => x < side && y < side) &&
    // In order, and so each of them once.
    cells.every(({ x, y }, i) => {
      const before = cells[i - 1];
      return !before || before.x < x || (before.x === x && before.y < y);
    });
  return known ? { level: Number(level), cells } : null;
}

export function isCells(text: string): boolean {
  return parse(text) !== null;
}

/** Whether one holds a cell of the other or a part of it, whatever their levels. */
export function overlaps(a: string, b: string): boolean {
  const [one, other] = [parse(a), parse(b)];
  if (!one || !other) return false;
  const level = Math.min(one.level, other.level);
  const at = ({ level: own, cells }: Cells) =>
    cells.map(({ x, y }) => `${x >> (own - level)}.${y >> (own - level)}`);
  const cells = new Set(at(one));
  return at(other).some((cell) => cells.has(cell));
}
