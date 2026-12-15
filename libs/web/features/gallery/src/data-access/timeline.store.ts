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
}

const initial: TimelineState = {
  items: [],
  nextCursor: null,
  months: [],
  loading: false,
  error: false,
  done: false,
};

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
  withComputed(({ items }) => ({
    groups: computed(() => groupByMonth(items())),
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

    async function load(): Promise<void> {
      const mine = ++generation;
      patchState(store, { loading: true, error: false });
      try {
        const [summary, page] = await Promise.all([api.summary(), api.page(null)]);
        if (mine !== generation) return;
        patchState(store, {
          items: page.items,
          nextCursor: page.nextCursor,
          months: summary.months,
          done: page.nextCursor === null,
          loading: false,
        });
      } catch {
        if (mine === generation) patchState(store, { loading: false, error: true });
      }
    }

    return {
      load,

      async loadMore(): Promise<void> {
        const cursor = store.nextCursor();
        if (store.loading() || store.done() || !cursor) return;
        const mine = generation;
        patchState(store, { loading: true });
        try {
          const page = await api.page(cursor);
          if (mine !== generation) return;
          patchState(store, {
            items: [...store.items(), ...page.items],
            nextCursor: page.nextCursor,
            done: page.nextCursor === null,
            loading: false,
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

      /** Re-reads the tiles still processing and puts their new state in place. */
      async pollProcessing(): Promise<void> {
        const ids = store.processingIds();
        if (ids.length === 0) return;
        const fresh = await Promise.all(ids.map((id) => api.asset(id).catch(() => null)));
        const byId = new Map(fresh.filter((item) => item !== null).map((item) => [item.id, item]));
        patchState(store, { items: store.items().map((item) => byId.get(item.id) ?? item) });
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
