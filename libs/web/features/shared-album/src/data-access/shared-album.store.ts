import { inject } from '@angular/core';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import type { GuestAlbum, GuestItem } from '@swarm-keeper/api-client';
import { GuestApi, isMissing } from './guest-api';

export type SharedAlbumStatus = 'loading' | 'ready' | 'missing' | 'error';

interface SharedAlbumState {
  /** `error` with an album: its next page did not come, and the photos read so far stay. */
  status: SharedAlbumStatus;
  album: GuestAlbum | null;
  items: GuestItem[];
  nextCursor: string | null;
}

const initial: SharedAlbumState = { status: 'loading', album: null, items: [], nextCursor: null };

/** The album of a link as friends see it, oldest first; provided on its route. */
export const SharedAlbumStore = signalStore(
  withState(initial),
  withMethods((store, api = inject(GuestApi)) => {
    let secret = '';
    /** Bumped by every open: answers for a link no longer shown are dropped. */
    let generation = 0;
    /** A next page is being read, or the album anew. */
    let reading = false;
    /** The last open, until its answer has come. */
    let opening: Promise<void> = Promise.resolve();

    /** Of an album closed meanwhile nothing stays on the page. */
    function failed(error: unknown): void {
      patchState(store, isMissing(error) ? { ...initial, status: 'missing' } : { status: 'error' });
    }

    function open(of: string): Promise<void> {
      return (opening = read(of));
    }

    async function read(of: string): Promise<void> {
      secret = of;
      const mine = ++generation;
      reading = false;
      patchState(store, initial);
      try {
        const [album, page] = await Promise.all([api.album(of), api.page(of)]);
        if (mine !== generation) return;
        patchState(store, {
          album,
          items: page.items,
          nextCursor: page.nextCursor,
          status: 'ready',
        });
      } catch (error) {
        if (mine === generation) failed(error);
      }
    }

    return {
      open,

      reload(): Promise<void> {
        return open(secret);
      },

      /**
       * Reads the album anew, as far as it was read: something is no longer in it. What is shown
       * stays until all of that is there, so that the page keeps its place. Says how the album is:
       * `error` when it could not be asked.
       */
      async refresh(): Promise<SharedAlbumStatus> {
        if (!store.album()) {
          await (store.status() === 'loading' ? opening : open(secret));
          return store.status();
        }
        const mine = ++generation;
        const shown = store.items().length;
        reading = true;
        try {
          const [album, first] = await Promise.all([api.album(secret), api.page(secret)]);
          const items = [...first.items];
          let nextCursor = first.nextCursor;
          while (mine === generation && nextCursor && items.length < shown) {
            const page = await api.page(secret, nextCursor);
            items.push(...page.items);
            nextCursor = page.nextCursor;
          }
          if (mine === generation) patchState(store, { album, items, nextCursor, status: 'ready' });
        } catch (error) {
          if (mine === generation) {
            if (!isMissing(error)) return 'error';
            failed(error);
          }
        } finally {
          if (mine === generation) reading = false;
        }
        return store.status();
      },

      async loadMore(): Promise<void> {
        const cursor = store.nextCursor();
        if (reading || !cursor) return;
        const mine = generation;
        reading = true;
        patchState(store, { status: 'ready' });
        try {
          const page = await api.page(secret, cursor);
          if (mine !== generation) return;
          patchState(store, {
            items: [...store.items(), ...page.items],
            nextCursor: page.nextCursor,
          });
        } catch (error) {
          if (mine === generation) failed(error);
        } finally {
          if (mine === generation) reading = false;
        }
      },
    };
  }),
);
