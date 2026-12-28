import { DestroyRef, computed, effect, inject, untracked } from '@angular/core';
import {
  patchState,
  signalStore,
  withComputed,
  withHooks,
  withMethods,
  withState,
} from '@ngrx/signals';
import type { TimelineCovers, TimelineMonth } from '@swarm-keeper/api-client';
import { UploadHub } from '@swarm-keeper/web-core';
import { yearsOf } from './periods';
import { TimelineApi } from './timeline-api';
import { type FilterQuery, type TimelineFilter, filterQuery } from './timeline-filter';
import { REFRESH_MS } from './timeline.store';

interface OverviewState {
  months: TimelineMonth[];
  /** The asset whose preview stands for a year (`YYYY`) or a month (`YYYY-MM`). */
  covers: ReadonlyMap<string, string>;
  /** The filter the counts belong to. */
  shown: TimelineFilter | null;
  /** The counts have been read. */
  loaded: boolean;
  /** The counts could not be read. */
  error: boolean;
  /** Only the covers could not be read: the tiles are there without them. */
  coversError: boolean;
}

/**
 * A file is uploaded before it is read: until then it stands under the date of the upload and has
 * no preview. So the archive is read again this long after the last upload, in ms.
 */
const SETTLE_MS = [5_000, 15_000, 45_000];

const NO_COVERS: ReadonlyMap<string, string> = new Map();

const initial: OverviewState = {
  months: [],
  covers: NO_COVERS,
  shown: null,
  loaded: false,
  error: false,
  coversError: false,
};

const byKey = ({ years, months }: TimelineCovers): ReadonlyMap<string, string> =>
  new Map([
    ...years.map(({ year, assetId }) => [year, assetId] as const),
    ...months.map(({ month, assetId }) => [month, assetId] as const),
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
    let lastRefresh = Number.NEGATIVE_INFINITY;
    let trailing: ReturnType<typeof setTimeout> | null = null;
    let settling: ReturnType<typeof setTimeout>[] = [];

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
      asked: Promise<ReadonlyMap<string, string> | null>,
      mine: number,
    ): Promise<void> {
      const covers = await asked;
      if (mine !== turn) return;
      if (covers) patchState(store, { covers, coversError: false });
      // Those shown stay good enough when a second reading fails.
      else if (store.covers().size === 0) patchState(store, { coversError: true });
    }

    /** Reads again, at most every `REFRESH_MS`. */
    function refresh(): void {
      const wait = lastRefresh + REFRESH_MS - Date.now();
      if (wait <= 0) {
        lastRefresh = Date.now();
        void read();
      } else {
        trailing ??= setTimeout(() => {
          trailing = null;
          lastRefresh = Date.now();
          void read();
        }, wait);
      }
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

      /** An upload has finished: reads again, now and while its files are being processed. */
      uploaded(): void {
        for (const timer of settling) clearTimeout(timer);
        settling = SETTLE_MS.map((ms) => setTimeout(refresh, ms));
        refresh();
      },

      cancelRefresh(): void {
        for (const timer of settling) clearTimeout(timer);
        if (trailing) clearTimeout(trailing);
        trailing = null;
      },
    };
  }),
  withHooks({
    onInit(store) {
      const hub = inject(UploadHub);
      let first = true;
      // A finished upload changes the archive: read again, but not on the first run.
      effect(() => {
        hub.changed();
        if (first) {
          first = false;
          return;
        }
        untracked(() => store.uploaded());
      });
      inject(DestroyRef).onDestroy(() => store.cancelRefresh());
    },
  }),
);
