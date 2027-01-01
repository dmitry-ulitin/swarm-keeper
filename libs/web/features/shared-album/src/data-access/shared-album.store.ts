import { inject } from '@angular/core';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import type { GuestAlbum, GuestItem } from '@swarm-keeper/api-client';
import { GuestApi } from './guest-api';

export type SharedAlbumStatus = 'loading' | 'ready' | 'missing' | 'error';

interface SharedAlbumState {
  /** `error` with an album: its next page did not come, and the photos read so far stay. */
  status: SharedAlbumStatus;
  album: GuestAlbum | null;
  items: GuestItem[];
  nextCursor: string | null;
}

const initial: SharedAlbumState = { status: 'loading', album: null, items: [], nextCursor: null };

/** No such link: it never was, is closed or replaced, or was damaged on its way. */
const isMissing = (error: unknown) =>
  [400, 404].includes((error as { status?: number } | null)?.status ?? 0);

/** The album of a link as friends see it, oldest first; provided on its route. */
export const SharedAlbumStore = signalStore(
  withState(initial),
  withMethods((store, api = inject(GuestApi)) => {
    let secret = '';
    /** Bumped by every open: answers for a link no longer shown are dropped. */
    let generation = 0;
    /** A next page is being read. */
    let reading = false;

    /** Of an album closed meanwhile nothing stays on the page. */
    function failed(error: unknown): void {
      patchState(store, isMissing(error) ? { ...initial, status: 'missing' } : { status: 'error' });
    }

    async function open(of: string): Promise<void> {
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
