/** What is selected on a page of photos, by id. Every function gives a new value. */
export interface Picks {
  ids: ReadonlySet<string>;
  /** The photo selected last: a range starts here. Null when it was taken out. */
  anchor: string | null;
  /** What was selected before the Shift+arrow stretch now under way. */
  base: ReadonlySet<string> | null;
}

export const NO_PICKS: Picks = { ids: new Set(), anchor: null, base: null };

/** How a selecting action that may need loading ended. */
export type Gathered = 'done' | 'cancelled' | 'failed';

/** The ids from `a` to `b` in either direction, both included; empty when either is missing. */
export function between(order: readonly string[], a: string, b: string): string[] {
  const [from, to] = [order.indexOf(a), order.indexOf(b)];
  if (from < 0 || to < 0) return [];
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

export function togglePick(picks: Picks, id: string): Picks {
  const ids = new Set(picks.ids);
  if (ids.delete(id)) return { ids, anchor: null, base: null };
  return { ids: ids.add(id), anchor: id, base: null };
}

/** Adds everything from the photo selected last to `id`, or `id` alone when there is none. */
export function pickRange(picks: Picks, order: readonly string[], id: string): Picks {
  const added = picks.anchor === null ? [] : between(order, picks.anchor, id);
  return { ids: new Set([...picks.ids, ...added, id]), anchor: id, base: null };
}

/**
 * Selects from `from`, where Shift was pressed, to `to`, and gives back what earlier steps of the
 * same stretch had added beyond it. `fresh`: Shift was just pressed.
 */
export function pickStretch(
  picks: Picks,
  order: readonly string[],
  from: string,
  to: string,
  fresh: boolean,
): Picks {
  const base = (fresh ? null : picks.base) ?? picks.ids;
  return { ids: new Set([...base, ...between(order, from, to)]), anchor: to, base };
}

/** All of a group that is wholly selected goes; otherwise the rest of it comes. */
export function toggleGroup(picks: Picks, group: readonly string[]): Picks {
  if (group.length === 0) return picks;
  if (!group.every((id) => picks.ids.has(id))) {
    return { ids: new Set([...picks.ids, ...group]), anchor: group[0]!, base: null };
  }
  const gone = new Set(group);
  return { ids: new Set([...picks.ids].filter((id) => !gone.has(id))), anchor: null, base: null };
}

/** Takes out photos that are there no more. */
export function dropPicks(picks: Picks, gone: ReadonlySet<string>): Picks {
  const ids = new Set([...picks.ids].filter((id) => !gone.has(id)));
  if (ids.size === picks.ids.size) return picks;
  const anchor = picks.anchor !== null && ids.has(picks.anchor) ? picks.anchor : null;
  return { ids, anchor, base: null };
}
