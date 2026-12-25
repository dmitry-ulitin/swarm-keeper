import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import type { TrashItem } from '@swarm-keeper/api-client';
import {
  type Gathered,
  NO_PICKS,
  type Picks,
  dropPicks,
  pickRange,
  pickStretch,
  toggleGroup,
  togglePick,
} from '@swarm-keeper/web-core';
import { TrashApi } from './trash-api';

/** The most ids one restore or purge request carries. */
export const MAX_IDS = 500;

export interface TrashGroup {
  /** The local day of deletion (`Date.toDateString()`), the group's key. */
  day: string;
  /** Any deletion time of that day, for the heading. */
  deletedAt: string;
  items: TrashItem[];
  /** All of the day is loaded: a later one follows, or there are no more pages. */
  complete: boolean;
}

interface TrashState {
  items: TrashItem[];
  nextCursor: string | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  selected: ReadonlySet<string>;
  /** The item selected last, where a range starts, or null. */
  anchor: string | null;
  /** What was selected before the Shift+arrow stretch now under way. */
  base: ReadonlySet<string> | null;
  /** The rest of a day is being read: the selection changes when it is in. */
  gathering: boolean;
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Consecutive items deleted on one local day; the trash comes newest deletion first. */
function groupByDay(items: readonly TrashItem[], more: boolean): TrashGroup[] {
  const groups: TrashGroup[] = [];
  for (const item of items) {
    const day = new Date(item.deletedAt).toDateString();
    const last = groups.at(-1);
    if (last?.day === day) last.items.push(item);
    else {
      if (last) last.complete = true;
      groups.push({ day, deletedAt: item.deletedAt, items: [item], complete: !more });
    }
  }
  return groups;
}

/** The caller's trash: pages, a selection, and restore, delete forever and empty. */
export const TrashStore = signalStore(
  withState<TrashState>({
    items: [],
    nextCursor: null,
    status: 'idle',
    selected: NO_PICKS.ids,
    anchor: null,
    base: null,
    gathering: false,
  }),
  withComputed(({ items, selected, nextCursor }) => ({
    groups: computed(() => groupByDay(items(), nextCursor() !== null)),
    selectedCount: computed(() => selected().size),
  })),
  withMethods((store, api = inject(TrashApi)) => {
    /** Bumped by every load from the top: a page requested before it is dropped. */
    let generation = 0;
    /** The next page being read, if any: whether it came. */
    let reading: Promise<boolean> | null = null;
    /** Tells the selection waiting for a day, if any, how it ended. */
    let gather: ((how: Gathered) => void) | null = null;

    const order = () => store.items().map((item) => item.id);

    function picks(): Picks {
      return { ids: store.selected(), anchor: store.anchor(), base: store.base() };
    }

    function pick({ ids, anchor, base }: Picks): void {
      patchState(store, { selected: ids, anchor, base });
    }

    function endGathering(how: Gathered): void {
      const end = gather;
      if (!end) return;
      gather = null;
      patchState(store, { gathering: false });
      end(how);
    }

    /** Reads the next page, or waits for the one being read. False when it did not come. */
    function readMore(): Promise<boolean> {
      if (reading) return reading;
      const cursor = store.nextCursor();
      if (!cursor || store.status() === 'loading') return Promise.resolve(false);
      const mine = generation;
      patchState(store, { status: 'loading' });
      const request = api
        .page(cursor)
        .then(
          (page) => {
            if (mine !== generation) return false;
            patchState(store, {
              items: [...store.items(), ...page.items],
              nextCursor: page.nextCursor,
              status: 'ready',
            });
            return true;
          },
          () => {
            if (mine === generation) patchState(store, { status: 'error' });
            return false;
          },
        )
        .finally(() => {
          if (reading === request) reading = null;
        });
      reading = request;
      return request;
    }

    const group = (day: string) => store.groups().find((other) => other.day === day);

    /** Reads pages until the day is whole, for the selection that `end` belongs to. */
    async function readDay(day: string, end: (how: Gathered) => void): Promise<void> {
      while (group(day)?.complete === false) {
        const came = await readMore();
        if (gather !== end) return;
        if (!came) return endGathering('failed');
      }
      pick(toggleGroup(picks(), group(day)?.items.map((item) => item.id) ?? []));
      endGathering('done');
    }

    /** From here on nothing counts that was asked for before. */
    function restart(): number {
      endGathering('cancelled');
      reading = null;
      return ++generation;
    }

    function drop(ids: readonly string[]): void {
      const gone = new Set(ids);
      patchState(store, {
        items: store.items().filter((item) => !gone.has(item.id)),
      });
      pick(dropPicks(picks(), gone));
    }

    return {
      async load(): Promise<void> {
        const mine = restart();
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
        await readMore();
      },

      toggle(id: string): void {
        endGathering('cancelled');
        pick(togglePick(picks(), id));
      },

      /** Adds everything from the item selected last to this one: all of it is loaded. */
      selectTo(id: string): Promise<Gathered> {
        endGathering('cancelled');
        pick(pickRange(picks(), order(), id));
        return Promise.resolve('done');
      },

      /** Selects all that was deleted that day, or takes it out when all of it is selected. */
      toggleDay(day: string): Promise<Gathered> {
        endGathering('cancelled');
        return new Promise((end) => {
          gather = end;
          if (group(day)?.complete === false) patchState(store, { gathering: true });
          void readDay(day, end);
        });
      },

      /** Shift+arrow: selects from where Shift was pressed, `fresh` on the first step. */
      stretch(from: string, to: string, fresh: boolean): void {
        endGathering('cancelled');
        pick(pickStretch(picks(), order(), from, to, fresh));
      },

      /** Stops a selection still loading; what was selected before it stays. */
      stopGathering(): void {
        endGathering('cancelled');
      },

      clearSelection(): void {
        endGathering('cancelled');
        pick(NO_PICKS);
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
        restart();
        patchState(store, {
          items: [],
          nextCursor: null,
          // A page still loading is dropped, and nobody else would end its wait.
          status: 'ready',
        });
        pick(NO_PICKS);
        return purged;
      },
    };
  }),
);
