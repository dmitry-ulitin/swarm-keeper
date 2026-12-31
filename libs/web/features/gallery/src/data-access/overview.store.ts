import { computed, inject } from '@angular/core';
import {
  patchState,
  signalStore,
  withComputed,
  withHooks,
  withMethods,
  withState,
} from '@ngrx/signals';
import type { TimelineCovers, TimelineMonth } from '@swarm-keeper/api-client';
import { yearsOf } from './periods';
import { readAfterUploads } from './read-after-uploads';
import { TimelineApi } from './timeline-api';
import { type FilterQuery, type TimelineFilter, filterQuery } from './timeline-filter';

interface Cover {
  assetId: string;
  pictureVersion: number;
}

interface OverviewState {
  months: TimelineMonth[];
  /** The asset whose preview stands for a year (`YYYY`) or a month (`YYYY-MM`). */
  covers: ReadonlyMap<string, Cover>;
  /** The filter the counts belong to. */
  shown: TimelineFilter | null;
  /** The counts have been read. */
  loaded: boolean;
  /** The counts could not be read. */
  error: boolean;
  /** Only the covers could not be read: the tiles are there without them. */
  coversError: boolean;
}

const NO_COVERS: ReadonlyMap<string, Cover> = new Map();

const initial: OverviewState = {
  months: [],
  covers: NO_COVERS,
  shown: null,
  loaded: false,
  error: false,
  coversError: false,
};

const byKey = ({ years, months }: TimelineCovers): ReadonlyMap<string, Cover> =>
  new Map([
    ...years.map(({ year, ...cover }) => [year, cover] as const),
    ...months.map(({ month, ...cover }) => [month, cover] as const),
  ]);

/** The years and months of the archive that match a filter, with their covers. */
export const OverviewStore = signalStore(
  withState(initial),
  withComputed(({ months }) => ({ years: computed(() => yearsOf(months())) })),
  withMethods((store, api = inject(TimelineApi)) => {
    let filter: TimelineFilter | null = null;
    let query: FilterQuery = {};
    /** Bumped by every reading: the answers to an earlier one are dropped. */
    let turn = 0;
    /** What is shown belongs to another filter: the next counts take its place, covers and all. */
    let replacing = true;

    const readCovers = () => api.covers(query).then(byKey, () => null);

    /** The counts first; their covers when they come, but never before them. */
    async function read(): Promise<void> {
      const mine = ++turn;
      const asking = filter;
      const asked = readCovers();
      const summary = await api.summary(query).catch(() => null);
      if (mine !== turn) return;
      if (!summary) {
        patchState(store, { error: true, ...(replacing && { ...initial, error: true }) });
        return;
      }
      const fresh = replacing;
      replacing = false;
      patchState(store, {
        months: summary.months,
        shown: asking,
        loaded: true,
        error: false,
        ...(fresh && { covers: NO_COVERS, coversError: false }),
      });
      await takeCovers(asked, mine);
    }

    async function takeCovers(
      asked: Promise<ReadonlyMap<string, Cover> | null>,
      mine: number,
    ): Promise<void> {
      const covers = await asked;
      if (mine !== turn) return;
      if (covers) patchState(store, { covers, coversError: false });
      // Those shown stay good enough when a second reading fails.
      else if (store.covers().size === 0) patchState(store, { coversError: true });
    }

    return {
      apply(next: TimelineFilter): void {
        filter = next;
        query = filterQuery(next, new Date());
        replacing = true;
        // With no tiles on the screen nothing says what is there until the counts are in.
        if (store.months().length === 0) patchState(store, { loaded: false });
        void read();
      },

      load(): void {
        void read();
      },

      retryCovers(): void {
        patchState(store, { coversError: false });
        void takeCovers(readCovers(), turn);
      },
    };
  }),
  withHooks({ onInit: (store) => readAfterUploads(store.load) }),
);
