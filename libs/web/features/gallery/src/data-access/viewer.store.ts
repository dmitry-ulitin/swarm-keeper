import { DestroyRef, InjectionToken, computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import type { AssetDetails } from '@swarm-keeper/api-client';
import { FaceChanges } from './face-changes';
import { FavoriteMarks } from './favorite-marks';
import { type FilterQuery, allNamed } from './timeline-filter';
import { ViewerApi, type ViewerNeighbors } from './viewer-api';

/** A video still being transcoded is asked about this often while it is shown. */
export const VIEWER_POLL_MS = 5000;
/** Where the panel's open state lives for the browser session. */
export const PANEL_KEY = 'sk.viewer.panel';
/** Details and neighbours fetched ahead are kept for this many assets. */
const CACHE_SIZE = 20;

/** Starts loading an image the viewer will likely show next. */
export const PRELOAD = new InjectionToken<(url: string) => void>('PRELOAD', {
  providedIn: 'root',
  factory: () => (url) => {
    new Image().src = url;
  },
});

export type ViewerStatus = 'loading' | 'ready' | 'missing' | 'error';

interface ViewerState {
  id: string | null;
  details: AssetDetails | null;
  neighbors: ViewerNeighbors | null;
  status: ViewerStatus;
  /** Set when the viewer pages through an album rather than the timeline. */
  albumId: string | null;
  /** The timeline's filter: its neighbours are the nearest that match. An album knows none. */
  query: FilterQuery;
  /** The people the filter asks for are not all named on the shown photo any more. */
  unnamed: boolean;
  panelOpen: boolean;
}

function storedPanel(): boolean {
  try {
    return sessionStorage.getItem(PANEL_KEY) === 'open';
  } catch {
    return false;
  }
}

const previewUrl = (id: string) => `/api/v1/assets/${id}/preview`;

/** The asset the viewer shows: its details, its neighbours, and whether the panel is open. */
export const ViewerStore = signalStore(
  withState<ViewerState>(() => ({
    id: null,
    details: null,
    neighbors: null,
    status: 'loading',
    albumId: null,
    query: {},
    unnamed: false,
    panelOpen: storedPanel(),
  })),
  withComputed(({ id, details, neighbors, albumId, query, unnamed }) => ({
    previousId: computed(() => neighbors()?.previous ?? null),
    nextId: computed(() => neighbors()?.next ?? null),
    /**
     * Where the timeline goes on closing: the photo shown last. One that has left the filter gives
     * way to the photo that would come next, else to the previous one.
     */
    landing: computed(() => {
      const shown = details();
      const left =
        unnamed() ||
        (query().visibility === 'private' && shown?.visibility === 'family') ||
        (query().favorite && shown?.favorite === false);
      return (left ? (neighbors()?.next ?? neighbors()?.previous) : null) ?? id();
    }),
    /** In an album: whether the caller may take the shown photo out, and whether it is the cover. */
    albumActions: computed(() => {
      const found = neighbors();
      if (!albumId() || !found || !('canRemove' in found) || !('isCover' in found)) return null;
      return { canRemove: found.canRemove, isCover: found.isCover };
    }),
  })),
  withMethods((store, api = inject(ViewerApi), preload = inject(PRELOAD)) => {
    /** Bumped by every `show`: answers for an asset no longer shown are dropped. */
    let generation = 0;
    /** Bumped by every reading of the shown photo's neighbours: only the last one counts. */
    let neighborsTurn = 0;
    let poll: ReturnType<typeof setTimeout> | null = null;
    const marks = inject(FavoriteMarks);
    const cache = new Map<string, Promise<AssetDetails>>();
    const neighborCache = new Map<string, Promise<ViewerNeighbors>>();

    function stopPoll(): void {
      if (poll !== null) clearTimeout(poll);
      poll = null;
    }
    inject(DestroyRef).onDestroy(stopPoll);

    function cached<T>(map: Map<string, Promise<T>>, id: string, load: () => Promise<T>) {
      const hit = map.get(id);
      if (hit) return hit;
      const pending = load();
      map.set(id, pending);
      pending.catch(() => map.delete(id));
      if (map.size > CACHE_SIZE) map.delete(map.keys().next().value!);
      return pending;
    }
    const fetchDetails = (id: string) => cached(cache, id, () => api.details(id));
    const fetchNeighbors = (id: string) => {
      const albumId = store.albumId();
      return cached(neighborCache, `${albumId ?? ''}|${id}`, () =>
        api.neighbors(id, albumId, store.query()),
      );
    };

    function prefetch(neighbors: ViewerNeighbors): void {
      for (const id of [neighbors.previous, neighbors.next]) {
        if (id === null) continue;
        preload(previewUrl(id));
        void fetchDetails(id).catch(() => undefined);
        void fetchNeighbors(id).catch(() => undefined);
      }
    }

    /** A processing video is asked again until its rendition is ready or failed. */
    function pollWhileProcessing(mine: number, id: string, details: AssetDetails): void {
      if (details.video?.status !== 'processing') return;
      poll = setTimeout(async () => {
        poll = null;
        try {
          const answer = await api.details(id);
          if (mine !== generation) return;
          // It may have been asked for before a mark was saved: the star on the screen is right.
          const favorite = store.details()?.favorite ?? answer.favorite;
          const fresh = { ...answer, favorite };
          cache.set(id, Promise.resolve(fresh));
          patchState(store, { details: fresh });
          pollWhileProcessing(mine, id, fresh);
        } catch {
          if (mine === generation) pollWhileProcessing(mine, id, details);
        }
      }, VIEWER_POLL_MS);
    }

    /** The details of `id`, asked for again when a change dropped them while they were on their way. */
    async function currentDetails(id: string): Promise<AssetDetails> {
      for (;;) {
        const asked = fetchDetails(id);
        const details = await asked;
        if (cache.get(id) === asked) return details;
      }
    }

    /**
     * Something joined or left the filter: reads the neighbours of the shown photo again. The old
     * ones stay until then, and when that fails.
     */
    async function refreshNeighbors(): Promise<void> {
      neighborCache.clear();
      const id = store.id();
      if (!id) return;
      const turn = ++neighborsTurn;
      try {
        const neighbors = await fetchNeighbors(id);
        if (turn !== neighborsTurn) return;
        patchState(store, { neighbors });
        prefetch(neighbors);
      } catch {
        if (turn === neighborsTurn && !store.neighbors()) {
          patchState(store, { neighbors: { previous: null, next: null } });
        }
      }
    }

    marks.listen((ids, favorite, step) => {
      for (const id of ids) {
        const details = store.details();
        if (details?.id !== id) cache.delete(id);
        else if (step === 'gone') {
          cache.delete(id);
          patchState(store, { details: null, status: 'missing' });
        } else {
          const next = { ...details, favorite };
          patchState(store, { details: next });
          cache.set(id, Promise.resolve(next));
        }
      }
      if (step !== 'shown' && store.query().favorite) void refreshNeighbors();
    });

    // What was fetched ahead may not match any more, nor the shown photo itself.
    inject(FaceChanges).listen((assetId, people) => {
      neighborCache.clear();
      const { person } = store.query();
      if (!person) return;
      if (assetId === store.id()) {
        patchState(store, { unnamed: people !== null && !allNamed(person, people) });
      }
      void refreshNeighbors();
    });

    async function show(id: string): Promise<void> {
      const mine = ++generation;
      const turn = ++neighborsTurn;
      stopPoll();
      patchState(store, {
        ...{ id, details: null, neighbors: null, status: 'loading' },
        unnamed: false,
      });
      const neighbors = fetchNeighbors(id);
      neighbors.catch(() => undefined);
      try {
        const details = marks.current(await currentDetails(id));
        if (mine !== generation) return;
        patchState(store, { details, status: 'ready' });
        pollWhileProcessing(mine, id, details);
      } catch (error) {
        if (mine !== generation) return;
        const status = (error as { status?: number }).status === 404 ? 'missing' : 'error';
        patchState(store, { status });
        return;
      }
      try {
        const found = await neighbors;
        if (turn !== neighborsTurn) return;
        patchState(store, { neighbors: found });
        prefetch(found);
      } catch (error) {
        if (turn !== neighborsTurn) return;
        // In an album, a 404 means the photo is no longer in it (or no longer seen there).
        if (store.albumId() && (error as { status?: number }).status === 404) {
          patchState(store, { details: null, status: 'missing' });
          return;
        }
        // Paging is lost for this asset, the asset itself is still shown.
        patchState(store, { neighbors: { previous: null, next: null } });
      }
    }

    function togglePanel(): void {
      const panelOpen = !store.panelOpen();
      patchState(store, { panelOpen });
      try {
        sessionStorage.setItem(PANEL_KEY, panelOpen ? 'open' : 'closed');
      } catch {
        // Storage may be off (private mode): the panel still toggles for this page.
      }
    }

    /** Moves the shown asset to the trash. The page decides where to go next. */
    async function remove(): Promise<void> {
      const id = store.id();
      if (!id) return;
      await api.deleteAssets([id]);
      // Cached neighbours around it still name it.
      cache.delete(id);
      neighborCache.clear();
    }

    /** Makes the shown photo a document; it leaves the timeline. The page decides where to go. */
    async function makeDocument(): Promise<void> {
      const id = store.id();
      if (!id) return;
      await api.setKind([id], 'document');
      cache.delete(id);
      neighborCache.clear();
    }

    /** Makes a document a photo again (the Undo of makeDocument). */
    async function makePhoto(id: string): Promise<void> {
      await api.setKind([id], 'photo');
      neighborCache.clear();
    }

    async function restore(id: string): Promise<void> {
      await api.restoreAssets([id]);
      neighborCache.clear();
    }

    /**
     * Changes who sees `ids` (the shown asset by default) and returns the ids that changed. The
     * shown details and the cache follow, so paging back does not show the old value.
     */
    async function setVisibility(
      visibility: AssetDetails['visibility'],
      ids: readonly string[] | null = null,
    ): Promise<string[]> {
      const targets = ids ?? (store.id() ? [store.id()!] : []);
      if (targets.length === 0) return [];
      const { changed } = await api.setVisibility([...targets], visibility);
      patchVisibility(changed, visibility);
      return changed;
    }

    /** Who sees `ids` changed elsewhere (adding to an album): the shown details and the cache follow. */
    function patchVisibility(ids: readonly string[], visibility: AssetDetails['visibility']): void {
      for (const id of ids) {
        const details = store.details();
        if (details?.id === id) {
          const next = { ...details, visibility };
          patchState(store, { details: next });
          cache.set(id, Promise.resolve(next));
        } else {
          cache.delete(id);
        }
      }
      // Such photos leave a filter by it, or come back.
      if (store.query().visibility) void refreshNeighbors();
    }

    /** Pages through what matches the timeline's filter; call before `show`. */
    function setFilter(query: FilterQuery): void {
      if (query === store.query()) return;
      neighborCache.clear();
      patchState(store, { query });
    }

    /** Pages through an album (its id) or the timeline (null); call before `show`. */
    function setAlbum(albumId: string | null): void {
      if (albumId === store.albumId()) return;
      neighborCache.clear();
      patchState(store, { albumId });
    }

    /** Takes the shown photo out of the album. The page decides where to go next. */
    async function removeFromAlbum(): Promise<void> {
      const id = store.id();
      const albumId = store.albumId();
      if (!id || !albumId) return;
      await api.removeFromAlbum(albumId, id);
      neighborCache.clear();
    }

    /** Makes the shown photo the album's cover. */
    async function makeCover(): Promise<void> {
      const id = store.id();
      const albumId = store.albumId();
      const found = store.neighbors();
      if (!id || !albumId) return;
      await api.makeCover(albumId, id);
      neighborCache.clear();
      if (found && 'isCover' in found)
        patchState(store, { neighbors: { ...found, isCover: true } });
    }

    return {
      setFilter,
      show,
      togglePanel,
      remove,
      restore,
      makeDocument,
      makePhoto,
      setVisibility,
      patchVisibility,
      setAlbum,
      removeFromAlbum,
      makeCover,
    };
  }),
);
