import { inject } from '@angular/core';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import type { Album, AlbumInput } from '@swarm-keeper/api-client';
import { AlbumsApi } from './albums-api';

interface AlbumsState {
  albums: Album[];
  status: 'loading' | 'ready' | 'error';
}

/** The albums the caller sees, newest first; provided on the albums route. */
export const AlbumsStore = signalStore(
  withState<AlbumsState>({ albums: [], status: 'loading' }),
  withMethods((store, api = inject(AlbumsApi)) => ({
    async load(): Promise<void> {
      patchState(store, { status: 'loading' });
      try {
        patchState(store, { albums: await api.list(), status: 'ready' });
      } catch {
        patchState(store, { status: 'error' });
      }
    },

    /** Creates an album and puts it first. A failure rethrows. */
    async create(input: AlbumInput): Promise<Album> {
      const album = await api.create(input);
      patchState(store, { albums: [album, ...store.albums()] });
      return album;
    },
  })),
);
