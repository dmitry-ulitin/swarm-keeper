import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import type { Album, AlbumItem, TimelineItem } from '@swarm-keeper/api-client';
import {
  type Gathered,
  NO_PICKS,
  type Picks,
  PictureChanges,
  dropPicks,
  pickRange,
  pickStretch,
  togglePick,
} from '@swarm-keeper/web-core';
import { AlbumsApi } from './albums-api';
import { FavoriteMarks } from './favorite-marks';
import { PlaceEdits } from './place-edits';
import { TagEdits } from './tag-edits';
import { TimelineApi } from './timeline-api';
import { withPicture } from './timeline-months';
import { MAX_IDS, chunks } from './requests';

type Visibility = TimelineItem['visibility'];

export type AlbumStatus = 'loading' | 'ready' | 'missing' | 'error';

interface AlbumState {
  albumId: string | null;
  album: Album | null;
  items: AlbumItem[];
  nextCursor: string | null;
  status: AlbumStatus;
  /** A next page is being read. */
  loadingMore: boolean;
  /** Every page is loaded. */
  done: boolean;
  selected: ReadonlySet<string>;
  /** The photo selected last, where a range starts, or null. */
  anchor: string | null;
  /** What was selected before the Shift+arrow stretch now under way. */
  base: ReadonlySet<string> | null;
  /** The rest of the album is being read for Select all: the selection changes when it is in. */
  gathering: boolean;
}

const initial: AlbumState = {
  albumId: null,
  album: null,
  items: [],
  nextCursor: null,
  status: 'loading',
  loadingMore: false,
  done: false,
  selected: NO_PICKS.ids,
  anchor: null,
  base: null,
  gathering: false,
};

/** One album: its header, its photos oldest first, and the selection; provided on its route. */
export const AlbumStore = signalStore(
  withState(initial),
  withComputed(({ items, selected, done }) => {
    const chosen = computed(() => items().filter((item) => selected().has(item.id)));
    return {
      selectedCount: computed(() => selected().size),
      /** Every photo of the album, with none left to load. */
      allSelected: computed(() => done() && selected().size === items().length),
      canRemoveSelection: computed(
        () => chosen().length > 0 && chosen().every((item) => item.canRemove),
      ),
      canDeleteSelection: computed(
        () => chosen().length > 0 && chosen().every((item) => item.canDelete),
      ),
      /** Something is selected, and all of it is a favorite already. */
      allFavoriteSelection: computed(
        () => chosen().length > 0 && chosen().every((item) => item.favorite),
      ),
      selectionVisibility: computed(() => ({
        canChange: chosen().length > 0 && chosen().every((item) => item.canChangeVisibility),
        anyPrivate: chosen().some((item) => item.visibility === 'private'),
        anyFamily: chosen().some((item) => item.visibility === 'family'),
      })),
    };
  }),
  withMethods((store, api = inject(AlbumsApi), assets = inject(TimelineApi)) => {
    const marks = inject(FavoriteMarks);
    /** Bumped by every open: answers for an album no longer shown are dropped. */
    let generation = 0;
    const id = () => store.albumId()!;
    /** The next page being read, if any: whether it came. */
    let reading: Promise<boolean> | null = null;
    /** Tells the Select all under way, if any, how it ended. */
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
      const cursor = store.nextCursor();
      if (reading) return reading;
      if (store.done() || !cursor) return Promise.resolve(false);
      const mine = generation;
      patchState(store, { loadingMore: true });
      const request = api
        .page(id(), cursor)
        .then(
          (page) => {
            if (mine !== generation) return false;
            patchState(store, {
              items: [...store.items(), ...page.items.map((item) => marks.current(item))],
              nextCursor: page.nextCursor,
              done: page.nextCursor === null,
              loadingMore: false,
              status: 'ready',
            });
            return true;
          },
          () => {
            if (mine === generation) patchState(store, { loadingMore: false, status: 'error' });
            return false;
          },
        )
        .finally(() => {
          if (reading === request) reading = null;
        });
      reading = request;
      return request;
    }

    /** Reads the pages left for the Select all that `end` belongs to, then selects them all. */
    async function readAll(end: (how: Gathered) => void): Promise<void> {
      while (!store.done()) {
        const came = await readMore();
        if (gather !== end) return;
        if (!came) return endGathering('failed');
      }
      pick({ ids: new Set(order()), anchor: null, base: null });
      endGathering('done');
    }

    async function open(albumId: string): Promise<void> {
      endGathering('cancelled');
      const mine = ++generation;
      reading = null;
      patchState(store, { ...initial, albumId });
      try {
        const [album, page] = await Promise.all([api.get(albumId), api.page(albumId)]);
        if (mine !== generation) return;
        patchState(store, {
          album,
          items: page.items.map((item) => marks.current(item)),
          nextCursor: page.nextCursor,
          done: page.nextCursor === null,
          status: 'ready',
        });
      } catch (error) {
        if (mine !== generation) return;
        const status = (error as { status?: number }).status === 404 ? 'missing' : 'error';
        patchState(store, { status });
      }
    }

    /** Reads the album's record again; the photos stay. */
    async function reloadAlbum(): Promise<void> {
      const album = await api.get(id()).catch(() => null);
      if (album) patchState(store, { album });
    }

    /** Drops tiles and their selection without a request, then re-reads the count. */
    async function drop(ids: readonly string[]): Promise<void> {
      const gone = new Set(ids);
      patchState(store, {
        items: store.items().filter((item) => !gone.has(item.id)),
      });
      pick(dropPicks(picks(), gone));
      if (ids.length > 0) await reloadAlbum();
    }

    /** Who sees these photos has changed: the private ones have left a family album. */
    async function follow(ids: readonly string[], visibility: Visibility): Promise<void> {
      if (visibility === 'private' && store.album()?.visibility === 'family') return drop(ids);
      const set = new Set(ids);
      patchState(store, {
        items: store.items().map((item) => (set.has(item.id) ? { ...item, visibility } : item)),
      });
      await reloadAlbum();
    }

    marks.listen((ids, favorite, step) => {
      const set = new Set(ids);
      const here = store.items().filter((item) => set.has(item.id));
      // The store outlives its page: a photo may be of the timeline.
      if (here.length === 0) return;
      if (step === 'gone') void drop(here.map((item) => item.id));
      else {
        patchState(store, {
          items: store.items().map((item) => (set.has(item.id) ? { ...item, favorite } : item)),
        });
      }
    });

    inject(PictureChanges).listen((change) => {
      patchState(store, { items: store.items().map((item) => withPicture(item, change)) });
    });

    const leave = ({ gone }: { gone: readonly string[] }) => {
      const here = store.items().filter((item) => gone.includes(item.id));
      if (here.length > 0) void drop(here.map((item) => item.id));
    };
    inject(TagEdits).listen(leave);
    inject(PlaceEdits).listen(leave);

    async function update(patch: Parameters<AlbumsApi['update']>[1]): Promise<void> {
      patchState(store, { album: await api.update(id(), patch) });
    }

    return {
      open,
      drop,
      reloadAlbum,

      reload(): Promise<void> {
        return open(id());
      },

      async loadMore(): Promise<void> {
        await readMore();
      },

      /** The viewer changed who sees these photos: the album follows, and so does the count. */
      patchVisibility(ids: readonly string[], visibility: Visibility): void {
        void follow(ids, visibility);
      },

      toggle(assetId: string): void {
        endGathering('cancelled');
        pick(togglePick(picks(), assetId));
      },

      /** Adds everything from the photo selected last to this one: all of it is loaded. */
      selectTo(assetId: string): Promise<Gathered> {
        endGathering('cancelled');
        pick(pickRange(picks(), order(), assetId));
        return Promise.resolve('done');
      },

      /** Selects the whole album, reading the rest of it first. */
      selectAll(): Promise<Gathered> {
        endGathering('cancelled');
        return new Promise((end) => {
          gather = end;
          patchState(store, { gathering: true });
          void readAll(end);
        });
      },

      /** Shift+arrow: selects from where Shift was pressed, `fresh` on the first step. */
      stretch(from: string, to: string, fresh: boolean): void {
        endGathering('cancelled');
        pick(pickStretch(picks(), order(), from, to, fresh));
      },

      /** Stops a Select all still loading; what was selected before it stays. */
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

      /** Takes the selection out of the album, MAX_IDS per request. A failure rethrows. */
      async removeSelected(): Promise<string[]> {
        const removed: string[] = [];
        try {
          for (const part of chunks([...store.selected()], MAX_IDS)) {
            removed.push(...(await api.removeAssets(id(), part)).removed);
          }
        } finally {
          await drop(removed);
        }
        return removed;
      },

      /** Moves the selection to the trash, MAX_IDS per request. A failure rethrows. */
      async deleteSelected(): Promise<string[]> {
        const deleted: string[] = [];
        try {
          for (const part of chunks([...store.selected()], MAX_IDS)) {
            await assets.deleteAssets(part);
            deleted.push(...part);
          }
        } finally {
          await drop(deleted);
        }
        return deleted;
      },

      /**
       * Changes who sees `ids` (the selection by default; the caller's own photos) and returns
       * the ids that changed. `leaveAlbums`: the person knows that they leave the family albums.
       */
      async setPhotoVisibility(
        visibility: Visibility,
        ids: readonly string[] = [...store.selected()],
        leaveAlbums = false,
      ): Promise<string[]> {
        const changed: string[] = [];
        try {
          for (const part of chunks(ids, MAX_IDS)) {
            changed.push(...(await assets.setVisibility(part, visibility, leaveAlbums)).changed);
          }
        } finally {
          await follow(changed, visibility);
        }
        return changed;
      },

      /**
       * Marks the selected photos as favorites, or takes the marks off, and clears the selection.
       * A failure rethrows; what is left to do stays selected.
       */
      async starSelected(favorite: boolean): Promise<string[]> {
        const before = store.selected();
        const ids = store
          .items()
          .flatMap((i) => (before.has(i.id) && i.favorite !== favorite ? [i.id] : []));
        try {
          return await marks.set(ids, favorite);
        } finally {
          const left = new Set(
            store.items().flatMap((i) => (i.favorite === favorite ? [] : [i.id])),
          );
          pick(dropPicks(picks(), new Set([...before].filter((id) => !left.has(id)))));
        }
      },

      /** Brings photos back from the trash and reloads the album. */
      async restore(ids: readonly string[]): Promise<void> {
        for (const part of chunks(ids, MAX_IDS)) await assets.restoreAssets(part);
        await open(id());
      },

      rename(title: string): Promise<void> {
        return update({ title });
      },

      /** A refusal (`ALBUM_HAS_OTHERS_PHOTOS`) rethrows and leaves the header as it was. */
      async setVisibility(visibility: Visibility, share: boolean): Promise<void> {
        await update(share ? { visibility, share } : { visibility });
        if (share) await open(id());
      },

      setCover(assetId: string): Promise<void> {
        return update({ coverAssetId: assetId });
      },

      deleteAlbum(): Promise<void> {
        return api.remove(id());
      },
    };
  }),
);
