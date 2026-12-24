import { inject } from '@angular/core';
import { patchState, signalStore, withHooks, withMethods, withState } from '@ngrx/signals';
import type { Album, AlbumInput } from '@swarm-keeper/api-client';
import { onAccountChange } from '@swarm-keeper/web-core';
import { AlbumsApi } from './albums-api';

interface AlbumsState {
  albums: Album[];
  status: 'loading' | 'ready' | 'error';
}

const initial: AlbumsState = { albums: [], status: 'loading' };

/** The albums the caller sees, newest first; provided on the albums route. */
export const AlbumsStore = signalStore(
  withState(initial),
  withMethods((store, api = inject(AlbumsApi)) => {
    /** Bumped by every load and reset: an answer asked for before it is dropped. */
    let generation = 0;
    return {
      async load(): Promise<void> {
        const mine = ++generation;
        patchState(store, { status: 'loading' });
        try {
          const albums = await api.list();
          if (mine === generation) patchState(store, { albums, status: 'ready' });
        } catch {
          if (mine === generation) patchState(store, { status: 'error' });
        }
      },

      reset(): void {
        generation++;
        patchState(store, initial);
      },

      /** Creates an album and puts it first. A failure rethrows. */
      async create(input: AlbumInput): Promise<Album> {
        const album = await api.create(input);
        patchState(store, { albums: [album, ...store.albums()] });
        return album;
      },
    };
  }),
  // The store outlives the page: another family must not see these albums, even for a moment.
  withHooks({ onInit: (store) => onAccountChange(() => store.reset()) }),
);
