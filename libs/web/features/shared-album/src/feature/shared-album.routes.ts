import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { PICTURE_SOURCE } from '@swarm-keeper/web-ui';
import { GuestViewerStore, SharedAlbumStore } from '../data-access';
import { GuestPictures } from './guest-pictures';

/**
 * `/s/:secret`, an album for friends without an account, with the viewer over it at `photos/:id`: a
 * child, so the album stays rendered and scrolled beneath. Outside the signed-in shell, with no
 * guard, and the same page for somebody with a session.
 */
export const SHARED_ALBUM_ROUTES: Routes = [
  {
    path: '',
    providers: [
      // Without the alias the keys would be `sharedAlbum.*`.
      provideTranslocoScope({ scope: 'shared-album', alias: 'shared-album' }),
      SharedAlbumStore,
      GuestPictures,
      { provide: PICTURE_SOURCE, useExisting: GuestPictures },
    ],
    loadComponent: () => import('./shared-album.page').then((m) => m.SharedAlbumPage),
    children: [
      { path: '', pathMatch: 'full', children: [] },
      {
        path: 'photos/:id',
        providers: [GuestViewerStore],
        loadComponent: () => import('./guest-viewer.page').then((m) => m.GuestViewerPage),
      },
      // Whatever a chat has glued to the address: the album, never the way to signing in.
      { path: '**', redirectTo: '' },
    ],
  },
];
