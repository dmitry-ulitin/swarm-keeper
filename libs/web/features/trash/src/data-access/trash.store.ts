import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import type { TrashItem } from '@swarm-keeper/api-client';
import { TrashApi } from './trash-api';

/** The most ids one restore or purge request carries. */
export const MAX_IDS = 500;

export interface TrashGroup {
  /** The local day of deletion (`Date.toDateString()`), the group's key. */
  day: string;
  /** Any deletion time of that day, for the heading. */
  deletedAt: string;
  items: TrashItem[];
}

interface TrashState {
  items: TrashItem[];
  nextCursor: string | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  selected: ReadonlySet<string>;
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Consecutive items deleted on one local day; the trash comes newest deletion first. */
function groupByDay(items: readonly TrashItem[]): TrashGroup[] {
  const groups: TrashGroup[] = [];
  for (const item of items) {
    const day = new Date(item.deletedAt).toDateString();
    const last = groups.at(-1);
    if (last?.day === day) last.items.push(item);
    else groups.push({ day, deletedAt: item.deletedAt, items: [item] });
  }
  return groups;
}

/** The caller's trash: pages, a selection, and restore, delete forever and empty. */
export const TrashStore = signalStore(
  withState<TrashState>({
    items: [],
    nextCursor: null,
    status: 'idle',
    selected: new Set<string>(),
  }),
  withComputed(({ items, selected }) => ({
    groups: computed(() => groupByDay(items())),
    selectedCount: computed(() => selected().size),
  })),
  withMethods((store, api = inject(TrashApi)) => {
    /** Bumped by every load from the top: a page requested before it is dropped. */
    let generation = 0;

    function drop(ids: readonly string[]): void {
      const gone = new Set(ids);
      patchState(store, {
        items: store.items().filter((item) => !gone.has(item.id)),
        selected: new Set([...store.selected()].filter((id) => !gone.has(id))),
      });
    }

    return {
      async load(): Promise<void> {
        const mine = ++generation;
        patchState(store, { status: 'loading' });
        try {
          const page = await api.page(null);
          if (mine !== generation) return;
          patchState(store, { items: page.items, nextCursor: page.nextCursor, status: 'ready' });
        } catch {
          if (mine === generation) patchState(store, { status: 'error' });
        }
      },

      async loadMore(): Promise<void> {
        const cursor = store.nextCursor();
        if (!cursor || store.status() === 'loading') return;
        const mine = generation;
        patchState(store, { status: 'loading' });
        try {
          const page = await api.page(cursor);
          if (mine !== generation) return;
          patchState(store, {
            items: [...store.items(), ...page.items],
            nextCursor: page.nextCursor,
            status: 'ready',
          });
        } catch {
          if (mine === generation) patchState(store, { status: 'error' });
        }
      },

      toggle(id: string): void {
        const next = new Set(store.selected());
        if (!next.delete(id)) next.add(id);
        patchState(store, { selected: next });
      },

      clearSelection(): void {
        patchState(store, { selected: new Set<string>() });
      },

      /** Brings the selection back; `alreadyLive` were dropped as the owner has those bytes. */
      async restoreSelected(): Promise<{ restored: number; alreadyLive: number }> {
        let restored = 0;
        let alreadyLive = 0;
        for (const part of chunks([...store.selected()], MAX_IDS)) {
          const result = await api.restore(part);
          restored += result.restored.length;
          alreadyLive += result.alreadyLive.length;
          drop(part);
        }
        return { restored, alreadyLive };
      },

      /** Deletes the selection for good; returns how many. */
      async purgeSelected(): Promise<number> {
        let purged = 0;
        for (const part of chunks([...store.selected()], MAX_IDS)) {
          purged += (await api.purge(part)).purged.length;
          drop(part);
        }
        return purged;
      },

      /** Deletes everything the caller sees in the trash for good; returns how many. */
      async empty(): Promise<number> {
        const { purged } = await api.empty();
        generation++;
        patchState(store, {
          items: [],
          nextCursor: null,
          // A page still loading is dropped, and nobody else would end its wait.
          status: 'ready',
          selected: new Set<string>(),
        });
        return purged;
      },
    };
  }),
);
