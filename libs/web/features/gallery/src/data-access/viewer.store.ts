import { DestroyRef, InjectionToken, computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import type { AssetDetails, AssetNeighbors } from '@swarm-keeper/api-client';
import { ViewerApi } from './viewer-api';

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
  neighbors: AssetNeighbors | null;
  status: ViewerStatus;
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
    panelOpen: storedPanel(),
  })),
  withComputed(({ neighbors }) => ({
    previousId: computed(() => neighbors()?.previous ?? null),
    nextId: computed(() => neighbors()?.next ?? null),
  })),
  withMethods((store, api = inject(ViewerApi), preload = inject(PRELOAD)) => {
    /** Bumped by every `show`: answers for an asset no longer shown are dropped. */
    let generation = 0;
    let poll: ReturnType<typeof setTimeout> | null = null;
    const cache = new Map<string, Promise<AssetDetails>>();
    const neighborCache = new Map<string, Promise<AssetNeighbors>>();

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
    const fetchNeighbors = (id: string) => cached(neighborCache, id, () => api.neighbors(id));

    function prefetch(neighbors: AssetNeighbors): void {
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
          const fresh = await api.details(id);
          if (mine !== generation) return;
          cache.set(id, Promise.resolve(fresh));
          patchState(store, { details: fresh });
          pollWhileProcessing(mine, id, fresh);
        } catch {
          if (mine === generation) pollWhileProcessing(mine, id, details);
        }
      }, VIEWER_POLL_MS);
    }

    async function show(id: string): Promise<void> {
      const mine = ++generation;
      stopPoll();
      patchState(store, { id, details: null, neighbors: null, status: 'loading' });
      const neighbors = fetchNeighbors(id);
      neighbors.catch(() => undefined);
      try {
        const details = await fetchDetails(id);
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
        if (mine !== generation) return;
        patchState(store, { neighbors: found });
        prefetch(found);
      } catch {
        // Paging is lost for this asset, the asset itself is still shown.
        if (mine === generation) patchState(store, { neighbors: { previous: null, next: null } });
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
      for (const id of changed) {
        const details = store.details();
        if (details?.id === id) {
          const next = { ...details, visibility };
          patchState(store, { details: next });
          cache.set(id, Promise.resolve(next));
        } else {
          cache.delete(id);
        }
      }
      return changed;
    }

    return { show, togglePanel, remove, restore, setVisibility };
  }),
);
