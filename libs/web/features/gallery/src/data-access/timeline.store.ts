import { DestroyRef, computed, effect, inject, untracked } from '@angular/core';
import {
  patchState,
  signalStore,
  withComputed,
  withHooks,
  withMethods,
  withState,
} from '@ngrx/signals';
import type { TimelineItem } from '@swarm-keeper/api-client';
import {
  type Gathered,
  NO_PICKS,
  type Picks,
  PictureChanges,
  UploadHub,
  dropPicks,
  pickRange,
  pickStretch,
  toggleGroup,
  togglePick,
} from '@swarm-keeper/web-core';
import { FaceChanges } from './face-changes';
import { FavoriteMarks } from './favorite-marks';
import { MAX_IDS, chunks, goneId } from './requests';
import { PlaceEdits } from './place-edits';
import { TagEdits } from './tag-edits';
import { TimelineApi } from './timeline-api';
import {
  type FilterQuery,
  type TimelineFilter,
  allNamed,
  allTagged,
  filterQuery,
  sameFilter,
} from './timeline-filter';
import {
  type MonthView,
  addPage,
  dropItems,
  mergeSummary,
  patchItems,
  patchPicture,
  placeItem,
  reconcileSelection,
  replaceItems,
  monthOf,
  withPicture,
} from './timeline-months';
import { WordChanges } from './word-changes';

/** Processing tiles are checked this often, at most this many at a time. */
export const POLL_MS = 5000;
export const POLL_MAX = 20;
/** Finished uploads reload the timeline at most this often. */
export const REFRESH_MS = 2000;
/** The most months read at the same time. */
export const MAX_LOADS = 3;

type Visibility = TimelineItem['visibility'];

interface TimelineState {
  /** What the requests carry; the viewer over the timeline uses the same. */
  query: FilterQuery;
  /** Every month of the archive, newest first, loaded or not. */
  months: MonthView[];
  /** The summary has been read: `months` is the whole archive. */
  loaded: boolean;
  /** The summary could not be read. A month that fails says so itself. */
  error: boolean;
  /** The selected items, in the order they were selected, whatever months are loaded. */
  chosen: ReadonlyMap<string, TimelineItem>;
  /** The photo selected last, where a range starts, unless it has left the selection since. */
  anchor: string | null;
  /** What was selected before the Shift+arrow stretch now under way. */
  base: ReadonlySet<string> | null;
  /** Months are being read for a range or a whole month: the selection changes when all are in. */
  gathering: boolean;
  /** The photo the page should bring to the screen, or null. */
  revealing: { id: string; month: string } | null;
}

const initial: TimelineState = {
  query: {},
  months: [],
  loaded: false,
  error: false,
  chosen: new Map(),
  anchor: null,
  base: null,
  gathering: false,
  revealing: null,
};

/** The month is not complete, or what is shown of it may be out of date. */
const needsReading = (month: MonthView) =>
  month.status === 'idle' || (month.status === 'ready' && month.stale);

/**
 * The timeline of the active family: the size of every month, the items of those that came near
 * the screen, the selection, and tiles still processing.
 */
export const TimelineStore = signalStore(
  withState(initial),
  withComputed(({ months, chosen }) => ({
    /** Every loaded item, in timeline order. */
    items: computed(() => months().flatMap((month) => month.items)),
    selected: computed<ReadonlySet<string>>(() => new Set(chosen().keys())),
    selectedItems: computed(() => [...chosen().values()]),
    selectedCount: computed(() => chosen().size),
    /** How many photos of each month are selected. */
    pickedByMonth: computed<ReadonlyMap<string, number>>(() => {
      const counts = new Map<string, number>();
      for (const item of chosen().values()) {
        const month = monthOf(item);
        counts.set(month, (counts.get(month) ?? 0) + 1);
      }
      return counts;
    }),
  })),
  withComputed(({ items, selectedItems }) => ({
    /** Something is selected, and the caller may delete every selected item. */
    canDeleteSelection: computed(
      () => selectedItems().length > 0 && selectedItems().every((item) => item.canDelete),
    ),
    /** What the selection allows: changing who sees it only when the caller owns every item. */
    selectionVisibility: computed(() => {
      const chosen = selectedItems();
      return {
        canChange: chosen.length > 0 && chosen.every((item) => item.canChangeVisibility),
        anyPrivate: chosen.some((item) => item.visibility === 'private'),
        anyFamily: chosen.some((item) => item.visibility === 'family'),
      };
    }),
    /** Something is selected, and all of it is a favorite already. */
    allFavoriteSelection: computed(
      () => selectedItems().length > 0 && selectedItems().every((item) => item.favorite),
    ),
    /** Every selected item is the caller's own photo: it may become a document. */
    canMakeDocumentSelection: computed(
      () =>
        selectedItems().length > 0 &&
        selectedItems().every((item) => item.kind === 'photo' && item.canChangeVisibility),
    ),
    /** Several are selected, all of them the caller's own photos: they may become one document. */
    canJoinSelection: computed(
      () =>
        selectedItems().length > 1 &&
        selectedItems().every((item) => item.kind === 'photo' && item.canChangeVisibility),
    ),
    processingIds: computed(() =>
      items()
        .filter((item) => item.status === 'processing')
        .slice(0, POLL_MAX)
        .map((item) => item.id),
    ),
  })),
  withMethods((store, api = inject(TimelineApi), marks = inject(FavoriteMarks)) => {
    let lastRefresh = Number.NEGATIVE_INFINITY;
    let trailing: ReturnType<typeof setTimeout> | null = null;
    /** Bumped by every reading of the summary: the answer to an earlier one is dropped. */
    let summaries = 0;
    /** The next summary may differ in anything, not only in what we changed ourselves. */
    let reloading = false;
    /** The filter applied last, or null before the first. */
    let applied: TimelineFilter | null = null;
    /** Bumped by every other filter: a month asked for under an earlier one is not shown. */
    let filters = 0;
    /** The months shown are of an earlier filter: the next summary takes their place whole. */
    let replacing = false;
    /** Bumped when the archive may have changed: a month asked for before that is read again. */
    let epoch = 0;
    /** Months near the screen, most wanted first. */
    let wanted: string[] = [];
    const reading = new Set<string>();
    /** Bumped by every request to reveal a photo, and by giving it up. */
    let reveals = 0;
    /** Stale months that could not be read again: they wait for the next reading of the summary. */
    const refused = new Set<string>();
    /** The selection waiting for months to be read, if any. */
    let gather: {
      /** The months it still lacks, newest first. */
      lacks: () => string[];
      finish: () => void;
      end: (how: Gathered) => void;
      /** Months read whole since it began. */
      had: Set<string>;
    } | null = null;

    const order = () => store.items().map((item) => item.id);
    const find = (name: string) => store.months().find((month) => month.month === name);

    /**
     * Starts reading wanted months, then those a selection waits for, as many as may be read at
     * once.
     */
    function pump(): void {
      if (replacing) return;
      for (const name of [...wanted, ...(gather?.lacks() ?? [])]) {
        if (reading.size >= MAX_LOADS) return;
        const month = find(name);
        if (!month || reading.has(name) || refused.has(name) || !needsReading(month)) continue;
        reading.add(name);
        void read(month).finally(() => {
          reading.delete(name);
          pump();
        });
      }
    }

    /** Items just read, as the marks on their way have them: favorites lose what is no longer one. */
    function asMarked(items: readonly TimelineItem[]): TimelineItem[] {
      const marked = items.map((item) => marks.current(item));
      return store.query().favorite ? marked.filter((item) => item.favorite) : marked;
    }

    /**
     * Reads what is missing of a month, or all of a stale one, which stays as it was until the
     * new reading is whole. Stops between pages when the month is no longer wanted.
     */
    async function read({ month: name, status, cursor: from }: MonthView): Promise<void> {
      const mine = epoch;
      const under = filters;
      const again = status === 'ready';
      const fresh: TimelineItem[] = [];
      let cursor = again ? null : from;
      try {
        do {
          const page = await api.monthPage(name, cursor, store.query());
          if (under !== filters) return;
          const items = asMarked(page.items);
          fresh.push(...items);
          const stale = mine !== epoch;
          if (!again) {
            patchState(store, { months: addPage(store.months(), name, { ...page, items }, stale) });
          } else if (page.nextCursor === null) {
            patchState(store, { months: replaceItems(store.months(), name, fresh, stale) });
          }
          cursor = page.nextCursor;
        } while (cursor !== null && (wanted.includes(name) || gather?.lacks().includes(name)));
        if (cursor === null) {
          const items = find(name)?.items ?? [];
          patchState(store, { chosen: reconcileSelection(store.chosen(), name, items) });
          gather?.had.add(name);
          advance();
        }
      } catch {
        if (under !== filters) return;
        const needed = gather?.lacks().includes(name);
        if (again) refused.add(name);
        else setStatus(name, 'failed');
        if (needed) endGathering('failed');
      }
    }

    function setStatus(name: string, status: MonthView['status']): void {
      patchState(store, {
        months: store
          .months()
          .map((month) => (month.month === name ? { ...month, status } : month)),
      });
    }

    /**
     * Reads the summary and takes it over. A reload overtaken by a recount is not lost: whichever
     * answer comes counts as a reload then.
     */
    async function readSummary(): Promise<void> {
      const mine = ++summaries;
      const summary = await api.summary(store.query()).catch(() => null);
      if (mine !== summaries) return;
      if (replacing && (summary || reloading)) {
        // The old photos could still be selected while the counts were read; they go now.
        endGathering('cancelled');
        pick(NO_PICKS);
      }
      if (!summary) {
        // Not loaded: while it is tried again, no months must not read as no photos.
        if (reloading) {
          patchState(store, { error: true, ...(replacing && { months: [], loaded: false }) });
        }
        return;
      }
      const mode = reloading ? 'reload' : 'recount';
      if (reloading) {
        epoch++;
        refused.clear();
      }
      reloading = false;
      const before = replacing ? [] : store.months();
      replacing = false;
      const months = mergeSummary(before, summary.months, mode);
      const left = new Set(months.map((month) => month.month));
      let chosen = store.chosen();
      for (const { month } of before) {
        if (!left.has(month)) chosen = reconcileSelection(chosen, month, []);
      }
      patchState(store, { months, chosen, loaded: true, error: false });
      advance();
      pump();
    }

    function picks(): Picks {
      const anchor = store.anchor();
      return {
        ids: store.selected(),
        anchor: anchor !== null && store.chosen().has(anchor) ? anchor : null,
        base: store.base(),
      };
    }

    function pick({ ids, anchor, base }: Picks): void {
      const known = store.chosen();
      const added = new Map<string, TimelineItem>();
      if ([...ids].some((id) => !known.has(id))) {
        for (const item of store.items()) if (ids.has(item.id)) added.set(item.id, item);
      }
      const chosen = new Map<string, TimelineItem>();
      for (const id of ids) {
        const item = known.get(id) ?? added.get(id);
        if (item) chosen.set(id, item);
      }
      patchState(store, { chosen, anchor, base });
    }

    function endGathering(how: Gathered): void {
      const ended = gather;
      if (!ended) return;
      gather = null;
      patchState(store, { gathering: false });
      if (how === 'done') ended.finish();
      ended.end(how);
    }

    /** Ends the selection that waits for months, once it has them all. */
    function advance(): void {
      if (gather?.lacks().length === 0) endGathering('done');
    }

    /** Reads the months `lacks` names, however often that changes, then runs `finish`. */
    function gatherFor(lacks: () => string[], finish: () => void): Promise<Gathered> {
      endGathering('cancelled');
      const now = lacks();
      if (now.length === 0) {
        finish();
        return Promise.resolve('done');
      }
      return new Promise((end) => {
        gather = { lacks, finish, end, had: new Set() };
        for (const name of now) {
          refused.delete(name);
          if (find(name)?.status === 'failed') setStatus(name, 'idle');
        }
        patchState(store, { gathering: true });
        pump();
      });
    }

    /**
     * The month may hold photos we do not know of: it changed since it was read. Every upload
     * makes all months stale, so once read for the selection under way, a month is read again only
     * when it is short of photos; else a long import would never let the selection end.
     */
    function outdated({ month, stale, items, photos, videos }: MonthView): boolean {
      return stale && !(gather?.had.has(month) && items.length >= photos + videos);
    }

    /**
     * The months a range between two photos lacks. Months load from their newest photo on, so the
     * older photo's own month needs no more than what is loaded of it, unless that is out of date.
     */
    function lackedBetween(a: string, b: string): string[] {
      const months = store.months();
      const at = (id: string) =>
        months.findIndex((month) => month.items.some((item) => item.id === id));
      const [from, to] = [at(a), at(b)];
      if (from < 0 || to < 0) return [];
      return months
        .slice(Math.min(from, to), Math.max(from, to) + 1)
        .filter((month, i, { length }) =>
          i === length - 1 ? outdated(month) : month.status !== 'ready' || outdated(month),
        )
        .map((month) => month.month);
    }

    /** Reads everything again; what is loaded stays on the screen until it is read again too. */
    async function load(): Promise<void> {
      reloading = true;
      patchState(store, { error: false });
      await readSummary();
    }

    /** Re-reads the month counts, after we changed something. */
    const refreshSummary = readSummary;

    /** Drops items from the timeline and from the selection, without a request. */
    function removeLocally(ids: readonly string[]): void {
      if (ids.length === 0) return;
      epoch++;
      const gone = new Set(ids);
      patchState(store, {
        months: dropItems(store.months(), gone),
        chosen: new Map([...store.chosen()].filter(([id]) => !gone.has(id))),
      });
    }

    /**
     * Sends `ids`, at most MAX_IDS per request. The server takes a request whole or not at all, so
     * a photo that is there no more is taken out here and the others are sent again. Returns
     * whether there were any such; other failures are rethrown.
     */
    async function sendAll(
      ids: readonly string[],
      send: (part: string[]) => Promise<void>,
    ): Promise<boolean> {
      let someGone = false;
      for (const part of chunks(ids, MAX_IDS)) {
        let left = part;
        while (left.length > 0) {
          try {
            await send(left);
            break;
          } catch (failure) {
            const gone = goneId(failure);
            if (gone === null || !left.includes(gone)) throw failure;
            someGone = true;
            removeLocally([gone]);
            left = left.filter((id) => id !== gone);
          }
        }
      }
      return someGone;
    }

    /** Changes the loaded items among `ids`, and the selected ones. */
    function patchLoaded(ids: readonly string[], change: Partial<TimelineItem>): void {
      epoch++;
      const changed = new Set(ids);
      patchState(store, {
        months: patchItems(store.months(), changed, change),
        chosen: new Map(
          [...store.chosen()].map(([id, item]) => [
            id,
            changed.has(id) ? { ...item, ...change } : item,
          ]),
        ),
      });
    }

    /** A photo was turned: it keeps its place, in the selection too. */
    inject(PictureChanges).listen((change) => {
      patchState(store, {
        months: patchPicture(store.months(), change),
        chosen: new Map([...store.chosen()].map(([id, item]) => [id, withPicture(item, change)])),
      });
    });

    /**
     * Sets `visibility` on the loaded items among `ids`; others are ignored. A timeline of private
     * photos loses those shown to the family, and is read again for those that come back.
     */
    function patchVisibility(ids: readonly string[], visibility: Visibility): void {
      if (ids.length === 0) return;
      if (store.query().visibility === 'private') {
        if (visibility === 'private') {
          void load();
        } else {
          removeLocally(ids);
          void refreshSummary();
        }
        return;
      }
      patchLoaded(ids, { visibility });
    }

    /** Photos a mark was refused for, while the selection is being marked. */
    let undone: Set<string> | null = null;

    /**
     * Shows a star as it is on its way, and as the server has it in the end. A timeline of
     * favorites loses what is no longer one, and is read again for what comes back.
     */
    marks.listen((ids, favorite, step) => {
      if (step === 'undone') for (const id of ids) undone?.add(id);
      if (step === 'gone') {
        removeLocally(ids);
        void refreshSummary();
      } else if (!store.query().favorite) {
        patchLoaded(ids, { favorite });
      } else if (step === 'undone' || (step === 'saved' && favorite)) {
        void load();
      } else if (!favorite) {
        removeLocally(ids);
        if (step === 'saved') void refreshSummary();
      }
    });

    /**
     * Only the server knows whether a photo still fits a search: after any change of its words
     * everything found is read again.
     */
    function searchAgain(): boolean {
      if (!store.query().q) return false;
      void load();
      return true;
    }
    inject(WordChanges).listen(searchAgain);

    /**
     * A timeline of certain people loses a photo they are no longer all named on, and is read again
     * for one that may have come back.
     */
    inject(FaceChanges).listen((id, people) => {
      if (searchAgain()) return;
      const { person } = store.query();
      if (!person) return;
      if (people && !allNamed(person, people)) {
        removeLocally([id]);
        void refreshSummary();
      } else if (!people || !store.items().some((item) => item.id === id)) {
        void load();
      }
    });

    /** A timeline of certain tags loses a photo that lost one, and is read again for one that got it. */
    inject(TagEdits).listen(({ added, removed, gone }) => {
      const asked = store.query().tag ?? [];
      const ofFilter = (links: typeof added) =>
        links.filter(({ name }) => asked.some((tag) => allTagged([tag], [name])));
      const lost = [...gone, ...ofFilter(removed).flatMap(({ ids }) => ids)];
      removeLocally(lost);
      if (searchAgain()) return;
      if (ofFilter(added).length > 0) void load();
      else if (lost.length > 0) void refreshSummary();
    });

    /** Which photos are of a place now, only the server knows: their names are its own, too. */
    inject(PlaceEdits).listen(({ gone }) => {
      removeLocally(gone);
      if (searchAgain()) return;
      if (store.query().place) void load();
      else if (gone.length > 0) void refreshSummary();
    });

    return {
      load,

      /**
       * Reads the timeline under `filter`, or does nothing when it is applied already. What is
       * shown stays until the new counts are in; the selection goes at once.
       */
      apply(filter: TimelineFilter): void {
        if (applied && sameFilter(applied, filter)) return;
        const query = filterQuery(filter, new Date());
        // The border must not move while the condition stays on.
        if (filter.uploaded && filter.uploaded === applied?.uploaded) {
          query.uploadedAfter = store.query().uploadedAfter!;
        }
        applied = filter;
        filters++;
        replacing = true;
        endGathering('cancelled');
        pick(NO_PICKS);
        // With no photos on the screen nothing says what is there until the counts are in.
        patchState(store, { query, ...(store.months().length === 0 && { loaded: false }) });
        void load();
      },

      removeLocally,
      refreshSummary,
      patchVisibility,

      /** The months near the screen, most wanted first; the others waiting are let go. */
      want(months: readonly string[]): void {
        wanted = [...months];
        pump();
      },

      /** Asks the page to bring a photo to the screen; one that is gone reveals nothing. */
      async reveal(id: string): Promise<void> {
        const mine = ++reveals;
        const known = store.items().find((item) => item.id === id);
        patchState(store, { revealing: known ? { id, month: monthOf(known) } : null });
        if (known) return;
        const item = await api.asset(id).catch(() => null);
        if (item && mine === reveals) {
          patchState(store, { revealing: { id, month: monthOf(item) } });
        }
      },

      /** The photo is on the screen, or no longer looked for. */
      revealed(): void {
        reveals++;
        patchState(store, { revealing: null });
      },

      /** Reads a failed month again, before the others. */
      retry(name: string): void {
        if (find(name)?.status !== 'failed') return;
        setStatus(name, 'idle');
        wanted = [name, ...wanted.filter((month) => month !== name)];
        pump();
      },

      /**
       * Changes who sees `ids`, at most MAX_IDS per request, and returns the ids that changed.
       * `leaveAlbums`: the person knows that they leave the family albums.
       * A failed request rethrows; what earlier requests changed is patched first.
       */
      async setVisibility(
        ids: readonly string[],
        visibility: Visibility,
        leaveAlbums = false,
      ): Promise<string[]> {
        const changed: string[] = [];
        try {
          const someGone = await sendAll(ids, async (part) => {
            changed.push(...(await api.setVisibility(part, visibility, leaveAlbums)).changed);
          });
          if (someGone) void refreshSummary();
        } finally {
          patchVisibility(changed, visibility);
        }
        return changed;
      },

      /**
       * Marks the selected photos as favorites, or takes the marks off, and clears the selection.
       * A failure rethrows; what is left to do stays selected, though it may have left the page.
       */
      async starSelected(favorite: boolean): Promise<string[]> {
        const before = store.chosen();
        const ids = [...before.values()].flatMap((i) => (i.favorite === favorite ? [] : [i.id]));
        const refused = (undone = new Set<string>());
        try {
          return await marks.set(ids, favorite);
        } finally {
          undone = null;
          patchState(store, {
            chosen: new Map([
              ...[...before].filter(([id]) => refused.has(id)),
              // Selected since.
              ...[...store.chosen()].filter(([id]) => !before.has(id)),
            ]),
            base: null,
          });
        }
      },

      toggle(id: string): void {
        endGathering('cancelled');
        pick(togglePick(picks(), id));
      },

      /** Adds everything from the photo selected last to this one, reading what lies between. */
      selectTo(id: string): Promise<Gathered> {
        const { anchor } = picks();
        return gatherFor(
          () => (anchor === null ? [] : lackedBetween(anchor, id)),
          () => pick(pickRange(picks(), order(), id)),
        );
      },

      /** Selects the whole month, or takes it out when all of it is selected. */
      toggleMonth(name: string): Promise<Gathered> {
        const now = find(name);
        // As its ring shows it: all of it is selected, so it only goes.
        const whole =
          now?.status === 'ready' &&
          (store.pickedByMonth().get(name) ?? 0) >= now.photos + now.videos;
        return gatherFor(
          () => {
            const month = whole ? undefined : find(name);
            return month && (month.status !== 'ready' || outdated(month)) ? [name] : [];
          },
          () => pick(toggleGroup(picks(), find(name)?.items.map((item) => item.id) ?? [])),
        );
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

      /** Lets go of these; the rest stays selected. */
      unselect(ids: readonly string[]): void {
        pick(dropPicks(picks(), new Set(ids)));
      },

      clearSelection(): void {
        endGathering('cancelled');
        pick(NO_PICKS);
      },

      /**
       * Moves the selection to the trash, at most MAX_IDS per request, and takes the tiles away.
       * A failed request rethrows; what earlier requests deleted is gone from the timeline.
       */
      async deleteSelected(): Promise<string[]> {
        const ids = [...store.selected()];
        const deleted: string[] = [];
        try {
          await sendAll(ids, async (part) => {
            await api.deleteAssets(part);
            deleted.push(...part);
          });
        } finally {
          removeLocally(deleted);
          await refreshSummary();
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
          await sendAll(ids, async (part) => {
            changed.push(...(await api.setKind(part, 'document')).changed);
          });
        } finally {
          removeLocally(changed);
          await refreshSummary();
        }
        return changed;
      },

      /** Makes documents photos again, then reads the timeline again. */
      async undoDocuments(ids: readonly string[]): Promise<void> {
        for (const part of chunks(ids, MAX_IDS)) await api.setKind(part, 'photo');
        await load();
      },

      /**
       * Joins the selected photos (MAX_IDS at most) into one document and takes them out of the
       * timeline; one that is there no more is left out, and with none left it fails. Answers the document's id.
       */
      async joinSelection(): Promise<string> {
        let id = '';
        try {
          await sendAll([...store.selected()], async (part) => {
            ({ id } = await api.join(part));
            removeLocally(part);
          });
        } finally {
          await refreshSummary();
        }
        if (!id) throw new Error('None of the photos is there any more');
        return id;
      },

      /** Takes the document apart: its pages are photos again, and the timeline is read again. */
      async undoJoin(id: string): Promise<void> {
        await api.split(id);
        await load();
      },

      /** Brings items back from the trash, then reads the timeline again. */
      async restore(ids: readonly string[]): Promise<void> {
        for (const part of chunks(ids, MAX_IDS)) await api.restoreAssets(part);
        await load();
      },

      /** Reads the timeline again, at most once per REFRESH_MS (a later call runs at the end). */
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
        const asked = new Map(store.items().map((item) => [item.id, item]));
        const fresh = await Promise.all(ids.map((id) => api.asset(id).catch(() => null)));
        const shown = new Map(store.items().map((item) => [item.id, item]));
        let months = store.months();
        let moved = false;
        const chosen = new Map(store.chosen());
        for (const answer of fresh) {
          const item = answer && marks.current(answer);
          const old = item && shown.get(item.id);
          // Changed since it was asked about (a star, who sees it): the next check asks again.
          if (!old || old !== asked.get(item.id)) continue;
          if (JSON.stringify(old) === JSON.stringify(item)) continue;
          months = placeItem(months, item);
          moved ||= old.sortAt !== item.sortAt;
          if (chosen.has(item.id)) chosen.set(item.id, item);
        }
        // The same tiles stay the same arrays: their rows are not laid out again.
        if (months === store.months()) return;
        patchState(store, { months, chosen });
        if (moved) await refreshSummary();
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
        store.stopGathering();
        store.want([]);
      });
    },
  }),
);
