export interface JustifiedTile {
  /** Index of the item in the input. */
  index: number;
  width: number;
}

export interface JustifiedRow {
  height: number;
  tiles: JustifiedTile[];
}

/** Thumbs are cropped to at most 4:1, so wider items are laid out as 4:1. */
const MAX_RATIO = 4;

/**
 * Justified rows: items keep their aspect ratio; each row grows until it fills the container,
 * then is scaled to fit it exactly. The last row keeps `rowHeight`. Missing sizes count as square.
 */
export function justify(
  items: readonly { width: number | null; height: number | null }[],
  containerWidth: number,
  rowHeight: number,
  gap: number,
): JustifiedRow[] {
  if (containerWidth <= 0) return [];
  const rows: JustifiedRow[] = [];
  let row: { index: number; ratio: number }[] = [];
  let ratios = 0;
  const close = (height: number) => {
    rows.push({
      height,
      tiles: row.map(({ index, ratio }) => ({ index, width: ratio * height })),
    });
    row = [];
    ratios = 0;
  };
  items.forEach((item, index) => {
    const ratio = item.width && item.height ? Math.min(item.width / item.height, MAX_RATIO) : 1;
    row.push({ index, ratio });
    ratios += ratio;
    const gaps = gap * (row.length - 1);
    if (ratios * rowHeight + gaps >= containerWidth) {
      close((containerWidth - gaps) / ratios);
    }
  });
  if (row.length > 0) close(rowHeight);
  return rows;
}
