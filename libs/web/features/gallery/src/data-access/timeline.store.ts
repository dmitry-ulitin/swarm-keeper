import { DestroyRef, computed, effect, inject, untracked } from '@angular/core';
import {
  patchState,
  signalStore,
  withComputed,
  withHooks,
  withMethods,
  withState,
} from '@ngrx/signals';
import type { TimelineItem, TimelineMonth } from '@swarm-keeper/api-client';
import { UploadHub } from '@swarm-keeper/web-core';
import { TimelineApi } from './timeline-api';

/** Processing tiles are checked this often, at most this many at a time. */
export const POLL_MS = 5000;
export const POLL_MAX = 20;
/** Finished uploads reload the timeline at most this often. */
export const REFRESH_MS = 2000;
/** The most ids one delete or restore request carries. */
export const MAX_IDS = 500;

export function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

type Visibility = TimelineItem['visibility'];

export interface TimelineGroup {
  /** `YYYY-MM` of the items' `sortAt`. */
  month: string;
  items: TimelineItem[];
}

interface TimelineState {
  items: TimelineItem[];
  nextCursor: string | null;
  months: TimelineMonth[];
  loading: boolean;
  error: boolean;
  /** Every page is loaded. */
  done: boolean;
  /** Ids of the selected tiles, in the order they were selected; kept across pages. */
  selected: ReadonlySet<string>;
}

const initial: TimelineState = {
  items: [],
  nextCursor: null,
  months: [],
  loading: false,
  error: false,
  done: false,
  selected: new Set<string>(),
};

/** Timeline order, as the API's keyset walks it: `(sortAt, id)` descending. */
function before(a: TimelineItem, b: TimelineItem): boolean {
  return a.sortAt > b.sortAt || (a.sortAt === b.sortAt && a.id > b.id);
}

/**
 * Puts `moved` into `items` (which is in timeline order) where their dates place them. Unless
 * every page is loaded, one that sorts after the last loaded item is left out: the page that
 * holds it brings it.
 */
function placeAll(items: TimelineItem[], moved: readonly TimelineItem[], done: boolean) {
  const out = [...items];
  for (const item of moved) {
    const last = out.at(-1);
    if (!done && (!last || before(last, item))) continue;
    const at = out.findIndex((other) => before(item, other));
    out.splice(at === -1 ? out.length : at, 0, item);
  }
  return out;
}

/** Consecutive items of one month, in timeline order. */
function groupByMonth(items: readonly TimelineItem[]): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  for (const item of items) {
    const month = item.sortAt.slice(0, 7);
    const last = groups.at(-1);
    if (last?.month === month) last.items.push(item);
    else groups.push({ month, items: [item] });
  }
  return groups;
}

/** The timeline of the active family: pages, month counts, and tiles still processing. */
export const TimelineStore = signalStore(
  withState(initial),
  withComputed(({ items, selected }) => ({
    groups: computed(() => groupByMonth(items())),
    selectedCount: computed(() => selected().size),
    /** Something is selected, and the caller may delete every selected item. */
    canDeleteSelection: computed(() => {
      if (selected().size === 0) return false;
      const byId = new Map(items().map((item) => [item.id, item]));
      return [...selected()].every((id) => byId.get(id)?.canDelete !== false);
    }),
    /** What the selection allows: changing who sees it only when the caller owns every item. */
    selectionVisibility: computed(() => {
      const chosen = items().filter((item) => selected().has(item.id));
      return {
        canChange: chosen.length > 0 && chosen.every((item) => item.canChangeVisibility),
        anyPrivate: chosen.some((item) => item.visibility === 'private'),
        anyFamily: chosen.some((item) => item.visibility === 'family'),
      };
    }),
    /** Every selected item is the caller's own photo: it may become a document. */
    canMakeDocumentSelection: computed(() => {
      if (selected().size === 0) return false;
      const byId = new Map(items().map((item) => [item.id, item]));
      return [...selected()].every((id) => {
        const item = byId.get(id);
        return item?.kind === 'photo' && item.canChangeVisibility;
      });
    }),
    processingIds: computed(() =>
      items()
        .filter((item) => item.status === 'processing')
        .slice(0, POLL_MAX)
        .map((item) => item.id),
    ),
  })),
  withMethods((store, api = inject(TimelineApi)) => {
    let lastRefresh = Number.NEGATIVE_INFINITY;
    let trailing: ReturnType<typeof setTimeout> | null = null;
    /** Bumped by every load from the top: a page requested before it is stale and dropped. */
    let generation = 0;

    /** Reads from the top as far down as was shown: a reload never pulls the page from under a scroll. */
    async function load(): Promise<void> {
      const mine = ++generation;
      const depth = store.items().length;
      patchState(store, { loading: true, error: false });
      try {
        const [summary, first] = await Promise.all([api.summary(), api.page(null)]);
        const items = [...first.items];
        let nextCursor = first.nextCursor;
        while (mine === generation && nextCursor !== null && items.length < depth) {
          const page = await api.page(nextCursor);
          items.push(...page.items);
          nextCursor = page.nextCursor;
        }
        if (mine !== generation) return;
        patchState(store, {
          items,
          nextCursor,
          months: summary.months,
          done: nextCursor === null,
          loading: false,
        });
      } catch {
        if (mine === generation) patchState(store, { loading: false, error: true });
      }
    }

    /** Drops items from the timeline and from the selection, without a request. */
    function removeLocally(ids: readonly string[]): void {
      const gone = new Set(ids);
      patchState(store, {
        items: store.items().filter((item) => !gone.has(item.id)),
        selected: new Set([...store.selected()].filter((id) => !gone.has(id))),
      });
    }

    /** Re-reads the month counts, after items left the timeline. */
    async function refreshSummary(): Promise<void> {
      const summary = await api.summary().catch(() => null);
      if (summary) patchState(store, { months: summary.months });
    }

    /** Sets `visibility` on the loaded items among `ids`; others are ignored. */
    function patchVisibility(ids: readonly string[], visibility: Visibility): void {
      const changed = new Set(ids);
      patchState(store, {
        items: store.items().map((item) => (changed.has(item.id) ? { ...item, visibility } : item)),
      });
    }

    return {
      load,
      removeLocally,
      refreshSummary,
      patchVisibility,

      /**
       * Changes who sees `ids`, at most MAX_IDS per request, and returns the ids that changed.
       * A failed request rethrows; what earlier requests changed is patched first.
       */
      async setVisibility(ids: readonly string[], visibility: Visibility): Promise<string[]> {
        const changed: string[] = [];
        try {
          for (const part of chunks(ids, MAX_IDS)) {
            changed.push(...(await api.setVisibility(part, visibility)).changed);
          }
        } finally {
          patchVisibility(changed, visibility);
        }
        return changed;
      },

      toggle(id: string): void {
        const next = new Set(store.selected());
        if (!next.delete(id)) next.add(id);
        patchState(store, { selected: next });
      },

      clearSelection(): void {
        patchState(store, { selected: new Set<string>() });
      },

      /**
       * Moves the selection to the trash, at most MAX_IDS per request, and takes the tiles away.
       * A failed request rethrows; what earlier requests deleted is gone from the timeline.
       */
      async deleteSelected(): Promise<string[]> {
        const ids = [...store.selected()];
        const deleted: string[] = [];
        try {
          for (const part of chunks(ids, MAX_IDS)) {
            await api.deleteAssets(part);
            deleted.push(...part);
          }
        } finally {
          removeLocally(deleted);
          if (deleted.length > 0) await refreshSummary();
        }
        return deleted;
      },

      /**
       * Makes the selected photos documents, at most MAX_IDS per request, and takes them out of
       * the timeline. A failed request rethrows; what earlier requests changed is gone.
       */
      async makeDocuments(): Promise<string[]> {
        const ids = [...store.selected()];
        const changed: string[] = [];
        try {
          for (const part of chunks(ids, MAX_IDS)) {
            changed.push(...(await api.setKind(part, 'document')).changed);
          }
        } finally {
          removeLocally(changed);
          if (changed.length > 0) await refreshSummary();
        }
        return changed;
      },

      /** Makes documents photos again, then reloads the timeline from the top. */
      async undoDocuments(ids: readonly string[]): Promise<void> {
        for (const part of chunks(ids, MAX_IDS)) await api.setKind(part, 'photo');
        await load();
      },

      /** Brings items back from the trash, then reloads the timeline from the top. */
      async restore(ids: readonly string[]): Promise<void> {
        for (const part of chunks(ids, MAX_IDS)) await api.restoreAssets(part);
        await load();
      },

      async loadMore(): Promise<void> {
        const cursor = store.nextCursor();
        if (store.loading() || store.done() || !cursor) return;
        const mine = generation;
        patchState(store, { loading: true });
        try {
          const page = await api.page(cursor);
          if (mine !== generation) return;
          // An item already shown higher up (it moved when it was processed) keeps only this copy.
          const fresh = new Set(page.items.map((item) => item.id));
          patchState(store, {
            items: [...store.items().filter((item) => !fresh.has(item.id)), ...page.items],
            nextCursor: page.nextCursor,
            done: page.nextCursor === null,
            loading: false,
            error: false,
          });
        } catch {
          if (mine === generation) patchState(store, { loading: false, error: true });
        }
      },

      /** Reloads from the top, at most once per REFRESH_MS (a later call runs at the end). */
      refresh(): void {
        const wait = lastRefresh + REFRESH_MS - Date.now();
        if (wait <= 0) {
          lastRefresh = Date.now();
          void load();
        } else {
          trailing ??= setTimeout(() => {
            trailing = null;
            lastRefresh = Date.now();
            void load();
          }, wait);
        }
      },

      /**
       * Re-reads the tiles still processing and puts their new state in place. Processing can
       * change an item's date (the taken time read from its metadata replaces the upload time),
       * so such an item moves to where the new date puts it, and the month counts are re-read.
       */
      async pollProcessing(): Promise<void> {
        const ids = store.processingIds();
        if (ids.length === 0) return;
        const fresh = await Promise.all(ids.map((id) => api.asset(id).catch(() => null)));
        const byId = new Map(fresh.filter((item) => item !== null).map((item) => [item.id, item]));
        const moved: TimelineItem[] = [];
        const kept: TimelineItem[] = [];
        let changed = false;
        for (const item of store.items()) {
          const next = byId.get(item.id) ?? item;
          changed ||= JSON.stringify(next) !== JSON.stringify(item);
          (next.sortAt === item.sortAt ? kept : moved).push(next);
        }
        // The same tiles stay the same array: a new one asks for the next page again.
        if (!changed) return;
        patchState(store, { items: placeAll(kept, moved, store.done()) });
        if (moved.length > 0) await refreshSummary();
      },

      cancelRefresh(): void {
        if (trailing) clearTimeout(trailing);
        trailing = null;
      },
    };
  }),
  withHooks({
    onInit(store) {
      const hub = inject(UploadHub);
      let first = true;
      // A finished upload changes the archive: reload, but not on the first read.
      effect(() => {
        hub.changed();
        if (first) {
          first = false;
          return;
        }
        untracked(() => store.refresh());
      });
      const timer = setInterval(() => void store.pollProcessing(), POLL_MS);
      inject(DestroyRef).onDestroy(() => {
        clearInterval(timer);
        store.cancelRefresh();
      });
    },
  }),
);
