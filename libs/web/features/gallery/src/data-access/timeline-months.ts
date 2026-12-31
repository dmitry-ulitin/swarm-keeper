import type { TimelineItem, TimelineMonth, TimelinePage } from '@swarm-keeper/api-client';
import type { PictureChange } from '@swarm-keeper/web-core';

/** One month of the timeline: its size from the summary, and what of it is loaded. */
export interface MonthView {
  /** `YYYY-MM` of the items' `sortAt`. */
  month: string;
  photos: number;
  videos: number;
  /** The sum of the items' proportions, for the month's height before it is loaded. */
  ratio: number;
  /** Loaded items in timeline order; the same array until something in the month changes. */
  items: readonly TimelineItem[];
  /** `idle`: not loaded, or only its first pages; `ready`: complete. */
  status: 'idle' | 'ready' | 'failed';
  /** Where the next page starts while only the first pages are loaded. */
  cursor: string | null;
  /** Complete, but to be read again when next near the screen. */
  stale: boolean;
}

/** `YYYY-MM` of an item: the month it is shown in. */
export const monthOf = (item: TimelineItem) => item.sortAt.slice(0, 7);

/** An item's proportion as the rows lay it out, and as `ratio` in the summary sums it. */
export const ratioOf = (item: TimelineItem) =>
  item.width && item.height ? Math.min(item.width / item.height, 4) : 1;

/** Timeline order, as the API's keyset walks it: `(sortAt, id)` descending. */
function before(a: TimelineItem, b: TimelineItem): boolean {
  return a.sortAt > b.sortAt || (a.sortAt === b.sortAt && a.id > b.id);
}

/**
 * Takes over a new summary; months missing from it go away. `reload`: anything may have changed,
 * so what is loaded becomes stale and failed months get another try. `recount`: only we changed
 * something, so a month is stale only when its number of items no longer matches.
 */
export function mergeSummary(
  months: readonly MonthView[],
  summary: readonly TimelineMonth[],
  mode: 'reload' | 'recount',
): MonthView[] {
  const known = new Map(months.map((month) => [month.month, month]));
  return summary.map((counts) => {
    const fresh: MonthView = { ...counts, items: [], status: 'idle', cursor: null, stale: false };
    const month = known.get(counts.month);
    if (!month) return fresh;
    if (month.status === 'ready') {
      const differs = month.items.length !== counts.photos + counts.videos;
      return { ...month, ...counts, stale: month.stale || mode === 'reload' || differs };
    }
    if (mode === 'recount') return { ...month, ...counts };
    // Its first pages stay on the screen and the rest follows; then all of it is read again.
    return { ...month, ...counts, status: 'idle', stale: month.items.length > 0 };
  });
}

/** Takes `ids` out of every month but `except`, leaving the counts to the summary. */
function takeOut(months: readonly MonthView[], ids: ReadonlySet<string>, except: string) {
  return months.map((month) =>
    month.month !== except && month.items.some((item) => ids.has(item.id))
      ? { ...month, items: month.items.filter((item) => !ids.has(item.id)) }
      : month,
  );
}

/**
 * Appends a page to an unfinished month; a `nextCursor` of null completes it. `stale`: the page may
 * be out of date already. A month with any such page stays stale until it is read again whole.
 */
export function addPage(
  months: readonly MonthView[],
  month: string,
  page: TimelinePage,
  stale = false,
): MonthView[] {
  const ids = new Set(page.items.map((item) => item.id));
  return takeOut(months, ids, month).flatMap((view) => {
    if (view.month !== month) return [view];
    const items = [...view.items.filter((item) => !ids.has(item.id)), ...page.items];
    const done = page.nextCursor === null;
    if (done && items.length === 0) return [];
    return [
      {
        ...view,
        items,
        cursor: page.nextCursor,
        status: done ? 'ready' : 'idle',
        stale: view.stale || stale,
      },
    ];
  });
}

/** Puts a complete new reading of a month in place of the old one. */
export function replaceItems(
  months: readonly MonthView[],
  month: string,
  items: readonly TimelineItem[],
  stale: boolean,
): MonthView[] {
  return takeOut(months, new Set(items.map((item) => item.id)), month).flatMap((view) => {
    if (view.month !== month) return [view];
    return items.length === 0 ? [] : [{ ...view, items, cursor: null, status: 'ready', stale }];
  });
}

/** Adds (1) or takes away (-1) an item in a month's counts. */
function counted(month: MonthView, item: TimelineItem, by: 1 | -1): MonthView {
  return {
    ...month,
    photos: month.photos + (item.kind === 'video' ? 0 : by),
    videos: month.videos + (item.kind === 'video' ? by : 0),
    ratio: month.ratio + by * ratioOf(item),
  };
}

/** Takes items away for good, and complete months that became empty with them. */
export function dropItems(months: readonly MonthView[], ids: ReadonlySet<string>): MonthView[] {
  return months.flatMap((month) => {
    const gone = month.items.filter((item) => ids.has(item.id));
    if (gone.length === 0) return [month];
    const items = month.items.filter((item) => !ids.has(item.id));
    if (items.length === 0 && month.status === 'ready') return [];
    return [{ ...gone.reduce((view, item) => counted(view, item, -1), month), items }];
  });
}

export function patchItems(
  months: readonly MonthView[],
  ids: ReadonlySet<string>,
  change: Partial<TimelineItem>,
): MonthView[] {
  return months.map((month) =>
    month.items.some((item) => ids.has(item.id))
      ? {
          ...month,
          items: month.items.map((item) => (ids.has(item.id) ? { ...item, ...change } : item)),
        }
      : month,
  );
}

/**
 * Puts a re-read item where its date puts it. Where that part of the timeline is not loaded the
 * item only goes away: the page that holds it brings it.
 */
export function placeItem(months: readonly MonthView[], item: TimelineItem): MonthView[] {
  const old = months.flatMap((month) => month.items).find((other) => other.id === item.id);
  if (old?.sortAt === item.sortAt) {
    return months.map((month) =>
      month.items.includes(old)
        ? {
            ...month,
            ratio: month.ratio + ratioOf(item) - ratioOf(old),
            items: month.items.map((other) => (other === old ? item : other)),
          }
        : month,
    );
  }
  return dropItems(months, new Set([item.id])).map((month) => {
    if (month.month !== monthOf(item)) return month;
    const last = month.items.at(-1);
    const grown = counted(month, item, 1);
    if (month.status !== 'ready' && (!last || before(last, item))) return grown;
    const at = month.items.findIndex((other) => before(item, other));
    const items = [...month.items];
    items.splice(at === -1 ? items.length : at, 0, item);
    return { ...grown, items };
  });
}

/** An item with the turned picture; the same one when it has it already. */
export function withPicture<T extends TimelineItem>(item: T, { id, edits }: PictureChange): T {
  const { pictureVersion, width, height } = edits;
  if (item.id !== id || item.pictureVersion >= pictureVersion) return item;
  return { ...item, pictureVersion, width, height };
}

/** Shows a turned picture in place of the one before, in a row laid out again. */
export function patchPicture(months: readonly MonthView[], change: PictureChange): MonthView[] {
  const old = months.flatMap(({ items }) => items).find(({ id }) => id === change.id);
  const item = old && withPicture(old, change);
  return item && item !== old ? placeItem(months, item) : [...months];
}

/**
 * The selection after `month` was read completely: fresh copies of its items in, and out what is
 * no longer there (someone else deleted it, or made it private). The same map when nothing changed.
 */
export function reconcileSelection(
  chosen: ReadonlyMap<string, TimelineItem>,
  month: string,
  items: readonly TimelineItem[],
): ReadonlyMap<string, TimelineItem> {
  if (chosen.size === 0) return chosen;
  const fresh = new Map(items.map((item) => [item.id, item]));
  let changed = false;
  const out = new Map<string, TimelineItem>();
  for (const [id, item] of chosen) {
    const now = fresh.get(id) ?? (monthOf(item) === month ? null : item);
    changed ||= now !== item;
    if (now) out.set(id, now);
  }
  return changed ? out : chosen;
}
