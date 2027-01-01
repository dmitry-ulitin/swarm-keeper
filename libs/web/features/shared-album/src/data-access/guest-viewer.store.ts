import { inject } from '@angular/core';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import type { GuestView } from '@swarm-keeper/api-client';
import { GuestApi, isMissing } from './guest-api';
import { SharedAlbumStore } from './shared-album.store';

/** `missing`: the item is no longer there, while the album is. */
export type GuestViewerStatus = 'loading' | 'ready' | 'missing' | 'error';

interface GuestViewerState {
  status: GuestViewerStatus;
  /** What is on the screen: while another item is `loading`, still the one before it. */
  view: GuestView | null;
}

const initial: GuestViewerState = { status: 'loading', view: null };

/**
 * The item of a shared album that the viewer shows, with its neighbours. Provided by the viewer
 * itself, not on its route: opened again, it knows nothing of what it showed before.
 */
export const GuestViewerStore = signalStore(
  withState(initial),
  withMethods((store, api = inject(GuestApi), album = inject(SharedAlbumStore)) => {
    let secret = '';
    /** Bumped by every open: answers for an item no longer asked for are dropped. */
    let generation = 0;

    return {
      async open(of: string, id: string): Promise<void> {
        const mine = ++generation;
        // Nothing of one link is shown under another.
        patchState(store, of === secret ? { status: 'loading' } : initial);
        secret = of;
        try {
          const view = await api.item(of, id);
          if (mine === generation) patchState(store, { view, status: 'ready' });
        } catch (error) {
          if (mine !== generation) return;
          // The same answer for an item and for the whole album: the album itself tells.
          const there = isMissing(error) && (await album.refresh()) !== 'error';
          if (mine === generation) {
            patchState(store, { view: null, status: there ? 'missing' : 'error' });
          }
        }
      },
    };
  }),
);
