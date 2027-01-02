import { DestroyRef, InjectionToken, computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import type { AssetDetails } from '@swarm-keeper/api-client';
import { PictureChanges, previewUrl } from '@swarm-keeper/web-core';
import { FaceChanges } from './face-changes';
import { FavoriteMarks } from './favorite-marks';
import { PhotoChanges } from './photo-changes';
import { PlaceEdits } from './place-edits';
import { TagEdits } from './tag-edits';
import { overlaps } from './place-cells';
import { type FilterQuery, allNamed, allTagged } from './timeline-filter';
import { ViewerApi, type ViewerNeighbors } from './viewer-api';
import { WordChanges } from './word-changes';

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

/** `tags` without those `removed` and with those `added`, in the order the server gives them. */
function retagged(tags: readonly string[], removed: string[], added: string[]): string[] {
  const left = tags.filter((tag) => !allTagged([tag], removed));
  const got = added.filter((tag) => !allTagged([tag], left));
  return [...left, ...got].sort((a, b) => a.localeCompare(b));
}

/** Whether a photo in this cell of the map, or in none, is of the place a filter asks for. */
const isOf = (place: string | undefined, cell: string | null): boolean =>
  !place || (place === 'none' ? cell === null : cell !== null && overlaps(place, cell));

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
        (query().favorite && shown?.favorite === false) ||
        (shown && !allTagged(query().tag ?? [], shown.tags)) ||
        (shown && !isOf(query().place, shown.place?.cell ?? null));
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
    /** Bumped by every reading of the shown photo's place after a change: only the last one counts. */
    let placeTurn = 0;
    let poll: ReturnType<typeof setTimeout> | null = null;
    const marks = inject(FavoriteMarks);
    const changes = inject(PhotoChanges);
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
        void fetchDetails(id).then(
          ({ edits }) => preload(previewUrl(id, edits.pictureVersion)),
          () => undefined,
        );
        void fetchNeighbors(id).catch(() => undefined);
      }
    }

    /** A processing video is asked again until its rendition is ready or failed. */
    function pollWhileProcessing(mine: number, id: string, details: AssetDetails): void {
      if (details.video?.status !== 'processing') return;
      poll = setTimeout(async () => {
        poll = null;
        const turn = placeTurn;
        try {
          const answer = await api.details(id);
          if (mine !== generation) return;
          // It may have been asked for before a change was saved: what is on the screen is right.
          const shown = store.details() ?? answer;
          const { favorite, description, tags } = shown;
          // A place may be news here, too: it is named after the upload.
          const { place } = turn === placeTurn ? answer : shown;
          const fresh = { ...answer, favorite, description, tags, place };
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

    /** What changed about a photo: on the screen at once, else it is asked for again when shown. */
    function patchDetails(id: string, change: (now: AssetDetails) => Partial<AssetDetails>): void {
      const details = store.details();
      if (details?.id !== id) {
        cache.delete(id);
        return;
      }
      const next = { ...details, ...change(details) };
      patchState(store, { details: next });
      cache.set(id, Promise.resolve(next));
    }

    /** There is no such photo any more. */
    function lose(id: string): void {
      cache.delete(id);
      if (store.details()?.id === id) patchState(store, { details: null, status: 'missing' });
    }

    marks.listen((ids, favorite, step) => {
      for (const id of ids) {
        if (step === 'gone') lose(id);
        else patchDetails(id, () => ({ favorite }));
      }
      if (step !== 'shown' && store.query().favorite) void refreshNeighbors();
    });

    const words = inject(WordChanges);
    /** Whether photos fit a search may change with any word on them. */
    function searchAgain(): boolean {
      if (!store.query().q) return false;
      void refreshNeighbors();
      return true;
    }
    words.listen(searchAgain);

    inject(TagEdits).listen(({ added, removed, gone }) => {
      const on = (links: typeof added, id: string) =>
        links.filter(({ ids }) => ids.includes(id)).map(({ name }) => name);
      for (const id of new Set([...added, ...removed].flatMap(({ ids }) => ids))) {
        patchDetails(id, ({ tags }) => ({ tags: retagged(tags, on(removed, id), on(added, id)) }));
      }
      for (const id of gone) lose(id);
      if (searchAgain()) return;
      const asked = store.query().tag ?? [];
      if (
        [...added, ...removed].some(({ name }) => asked.some((tag) => allTagged([tag], [name])))
      ) {
        void refreshNeighbors();
      }
    });

    /**
     * The names of a new place are the server's; all else about the photo is right as shown. Not
     * from the cache: a star or a tag meanwhile puts the photo there with its old place.
     */
    async function readPlace(id: string): Promise<void> {
      cache.delete(id);
      if (store.details()?.id !== id) return;
      const [mine, turn] = [generation, ++placeTurn];
      const answer = await api.details(id).catch(() => null);
      if (answer && mine === generation && turn === placeTurn) {
        patchDetails(id, () => ({ place: answer.place }));
      } else cache.delete(id);
    }

    // Its copy may be of another type and size, which the change does not say.
    inject(PictureChanges).listen(async ({ id, edits }) => {
      const { width, height } = edits;
      patchDetails(id, () => ({ edits, width, height }));
      if (store.details()?.id !== id) return;
      const mine = generation;
      const answer = await api.details(id).catch(() => null);
      if (mine !== generation || !answer) return;
      if (answer.edits.pictureVersion !== store.details()?.edits.pictureVersion) return;
      patchDetails(id, () => ({ mime: answer.mime, size: answer.size }));
    });

    inject(PlaceEdits).listen(({ changed, gone }) => {
      for (const id of changed.flatMap(({ ids }) => ids)) void readPlace(id);
      for (const id of gone) lose(id);
      if (!searchAgain() && store.query().place) void refreshNeighbors();
    });

    // What was fetched ahead may not match any more, nor the shown photo itself.
    inject(FaceChanges).listen((assetId, people) => {
      neighborCache.clear();
      const { person, q } = store.query();
      if (!person && !q) return;
      if (person && assetId === store.id()) {
        patchState(store, { unnamed: people !== null && !allNamed(person, people) });
      }
      void refreshNeighbors();
    });

    async function show(id: string): Promise<void> {
      const mine = ++generation;
      const turn = ++neighborsTurn;
      stopPoll();
      const status = 'loading';
      patchState(store, { id, details: null, neighbors: null, status, unnamed: false });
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
      changes.tell();
    }

    /** Makes the shown photo a document; it leaves the timeline. The page decides where to go. */
    async function makeDocument(): Promise<void> {
      const id = store.id();
      if (!id) return;
      await api.setKind([id], 'document');
      cache.delete(id);
      neighborCache.clear();
      changes.tell();
    }

    /** Makes a document a photo again (the Undo of makeDocument). */
    async function makePhoto(id: string): Promise<void> {
      await api.setKind([id], 'photo');
      neighborCache.clear();
      changes.tell();
    }

    async function restore(id: string): Promise<void> {
      await api.restoreAssets([id]);
      neighborCache.clear();
      changes.tell();
    }

    /**
     * Changes who sees `ids` (the shown asset by default) and returns the ids that changed. The
     * shown details and the cache follow, so paging back does not show the old value.
     * `leaveAlbums`: the person knows that they leave the family albums.
     */
    async function setVisibility(
      visibility: AssetDetails['visibility'],
      ids: readonly string[] | null = null,
      leaveAlbums = false,
    ): Promise<string[]> {
      const targets = ids ?? (store.id() ? [store.id()!] : []);
      if (targets.length === 0) return [];
      const { changed } = await api.setVisibility([...targets], visibility, leaveAlbums);
      patchVisibility(changed, visibility);
      return changed;
    }

    /** Who sees `ids` changed elsewhere (adding to an album): the shown details and the cache follow. */
    function patchVisibility(ids: readonly string[], visibility: AssetDetails['visibility']): void {
      for (const id of ids) patchDetails(id, () => ({ visibility }));
      // Such photos leave a filter by it, or come back.
      if (store.query().visibility) void refreshNeighbors();
      // Or a family album.
      else if (store.albumId()) neighborCache.clear();
      if (ids.length > 0) changes.tell();
    }

    /** Sets the description of the photo `id`, shown or not. Rejects on failure. */
    async function describe(id: string, text: string | null): Promise<void> {
      const { description } = await api.describe(id, text);
      patchDetails(id, () => ({ description }));
      words.tell();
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
      describe,
      setAlbum,
      removeFromAlbum,
      makeCover,
    };
  }),
);
