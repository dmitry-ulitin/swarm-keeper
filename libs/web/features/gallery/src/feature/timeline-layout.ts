import { type JustifiedRow, justify } from '@swarm-keeper/web-ui';
import type { MonthView, TimelineItem } from '../data-access';

/**
 * The whole archive on one tall canvas: a heading and rows for each month, and an estimated
 * height for what is not loaded. Every `top` is in px from the top of the canvas.
 */
export interface TimelineLayout {
  /** Newest month first. */
  blocks: MonthBlock[];
  height: number;
  /** The height of a month's heading, which every block starts with. */
  heading: number;
}

export interface MonthBlock {
  month: string;
  photos: number;
  videos: number;
  status: MonthView['status'];
  top: number;
  height: number;
  rows: PlacedRow[];
  /** The part not loaded yet, estimated. */
  rest: { top: number; height: number } | null;
}

export interface PlacedRow {
  /** The row's number in its month. */
  index: number;
  top: number;
  height: number;
  tiles: PlacedTile[];
}

export interface PlacedTile {
  item: TimelineItem;
  width: number;
}

export interface LayoutOptions {
  width: number;
  /** The tallest a row may be. */
  rowHeight: number;
  gap: number;
  heading: number;
}

/** A place in the archive: a month's index and how far into its block, 0 to 1. */
export interface Place {
  index: number;
  part: number;
}

/** The rule of `justify`, and of `ratio` in the summary. */
const MAX_RATIO = 4;
const ratioOf = (item: TimelineItem) =>
  item.width && item.height ? Math.min(item.width / item.height, MAX_RATIO) : 1;

/** How tall the rows of `count` items are, going by the sum of their proportions. */
export function estimateHeight(ratio: number, count: number, o: LayoutOptions): number {
  if (count <= 0 || o.width <= 0) return 0;
  const total = ratio * o.rowHeight + o.gap * count;
  if (total <= o.width) return o.rowHeight + o.gap;
  // A row closes, on average, half a tile past the width, and is then scaled back to it.
  const natural = o.width + total / count / 2;
  return Math.ceil(total / natural) * ((o.rowHeight * o.width) / natural + o.gap);
}

/** Rows by the array of items they were made of: a month that did not change keeps its rows. */
const cache = new WeakMap<readonly TimelineItem[], { key: string; rows: JustifiedRow[] }>();

function rowsOf(items: readonly TimelineItem[], o: LayoutOptions): JustifiedRow[] {
  const key = `${o.width}|${o.rowHeight}|${o.gap}`;
  const hit = cache.get(items);
  if (hit?.key === key) return hit.rows;
  const rows = justify(items, o.width, o.rowHeight, o.gap);
  cache.set(items, { key, rows });
  return rows;
}

export function layoutTimeline(months: readonly MonthView[], o: LayoutOptions): TimelineLayout {
  let top = 0;
  const blocks = months.map((month): MonthBlock => {
    const start = top;
    top += o.heading;
    const rows = rowsOf(month.items, o).map((row, index): PlacedRow => {
      const placed = {
        index,
        top,
        height: row.height,
        tiles: row.tiles.map((tile) => ({ item: month.items[tile.index]!, width: tile.width })),
      };
      top += row.height + o.gap;
      return placed;
    });
    const missing = month.photos + month.videos - month.items.length;
    let rest: MonthBlock['rest'] = null;
    if (month.status !== 'ready' && missing > 0) {
      const shown = month.items.reduce((sum, item) => sum + ratioOf(item), 0);
      const height = estimateHeight(Math.max(month.ratio - shown, 0), missing, o);
      rest = { top, height };
      top += height;
    }
    return {
      month: month.month,
      photos: month.photos,
      videos: month.videos,
      status: month.status,
      top: start,
      height: top - start,
      rows,
      rest,
    };
  });
  return { blocks, height: top, heading: o.heading };
}

/** The first index whose `end` is past `top`; the length when there is none. */
function firstPast(list: readonly { top: number; height: number }[], top: number): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (list[mid]!.top + list[mid]!.height > top) high = mid;
    else low = mid + 1;
  }
  return low;
}

/** Blocks touching [from, to], each with only its rows touching it, plus the row of `keepId`. */
export function visibleBlocks(
  layout: TimelineLayout,
  from: number,
  to: number,
  keepId: string | null = null,
): MonthBlock[] {
  const out: MonthBlock[] = [];
  for (let i = firstPast(layout.blocks, from); i < layout.blocks.length; i++) {
    const block = layout.blocks[i]!;
    if (block.top > to) break;
    const rows: PlacedRow[] = [];
    for (let r = firstPast(block.rows, from); r < block.rows.length; r++) {
      if (block.rows[r]!.top > to) break;
      rows.push(block.rows[r]!);
    }
    out.push({ ...block, rows });
  }
  const kept = keepId === null ? null : locate(layout, keepId);
  if (!kept) return out;
  const shown = out.find((block) => block.month === kept.block.month);
  if (!shown) out.push({ ...kept.block, rows: [kept.row] });
  else if (!shown.rows.includes(kept.row)) shown.rows.push(kept.row);
  shown?.rows.sort((a, b) => a.index - b.index);
  return out.sort((a, b) => a.top - b.top);
}

function locate(layout: TimelineLayout, id: string): { block: MonthBlock; row: PlacedRow } | null {
  for (const block of layout.blocks) {
    for (const row of block.rows) {
      if (row.tiles.some((tile) => tile.item.id === id)) return { block, row };
    }
  }
  return null;
}

export function findRow(layout: TimelineLayout, id: string): PlacedRow | null {
  return locate(layout, id)?.row ?? null;
}

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);

export function placeAt(layout: TimelineLayout, top: number): Place {
  if (layout.blocks.length === 0 || top <= 0) return { index: 0, part: 0 };
  const index = Math.min(firstPast(layout.blocks, top), layout.blocks.length - 1);
  const block = layout.blocks[index]!;
  return { index, part: clamp((top - block.top) / (block.height || 1), 1) };
}

export function topOf(layout: TimelineLayout, place: Place): number {
  const block = layout.blocks[clamp(place.index, layout.blocks.length - 1)];
  return block ? block.top + clamp(place.part, 1) * block.height : 0;
}

/**
 * Where `top` of the layout `before` is in `after`, so that what is on the screen stays there:
 * the first visible tile, or the same part of the month over its heading or placeholders. The
 * very top stays the very top: a photo that has just arrived there must be seen.
 */
export function heldTop(before: TimelineLayout, top: number, after: TimelineLayout): number {
  if (top <= 0 || before.blocks.length === 0 || after.blocks.length === 0) return 0;
  const block = before.blocks[Math.min(firstPast(before.blocks, top), before.blocks.length - 1)]!;
  const first = firstPast(block.rows, top);
  if (top >= block.top + before.heading && first < block.rows.length) {
    // Tiles in reading order from the first visible row; the few next rows cover deleted ones.
    for (const row of block.rows.slice(first)) {
      for (const tile of row.tiles) {
        const now = findRow(after, tile.item.id);
        if (!now) continue;
        const part = row === block.rows[first] ? (top - row.top) / row.height : 0;
        return now.top + part * now.height;
      }
    }
  }
  // Months are newest first: the same one, else the next older, else the oldest there is.
  const now = after.blocks.find((other) => other.month <= block.month) ?? after.blocks.at(-1)!;
  if (now.month !== block.month) return now.top;
  const into = top - block.top;
  if (into <= before.heading) return now.top + Math.min(into, after.heading);
  const part = (into - before.heading) / Math.max(block.height - before.heading, 1);
  return now.top + after.heading + part * (now.height - after.heading);
}
