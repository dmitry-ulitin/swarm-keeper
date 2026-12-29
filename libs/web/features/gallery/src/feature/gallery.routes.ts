import type { Routes, UrlMatcher } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { keepUnsaved } from '@swarm-keeper/web-core';
import { AlbumStore, AlbumsStore, PhotoFacesStore, ViewerStore } from '../data-access';

/** `/years` and `/months` as one route: going from one to the other keeps the page. */
export const overviewMatcher: UrlMatcher = (segments) => {
  const [level, ...rest] = segments;
  if (!level || rest.length > 0 || !['years', 'months'].includes(level.path)) return null;
  return { consumed: segments, posParams: { level } };
};

/**
 * `/years` and `/months`, the archive as a tile per year or month; `/map`, where it was taken, with the viewer over it at `/map/photos/:id`; `/albums`, the albums; `/albums/:albumId`, one album, with the viewer over it at
 * `photos/:id`; `/`, the timeline, and `/photos/:id`, the viewer over it: a child, so
 * the timeline stays rendered and scrolled beneath. Children of the signed-in shell (which holds authGuard).
 */
export const GALLERY_ROUTES: Routes = [
  {
    path: 'albums',
    pathMatch: 'full',
    providers: [provideTranslocoScope('gallery'), AlbumsStore],
    loadComponent: () => import('./albums.page').then((m) => m.AlbumsPage),
  },
  {
    path: 'albums/:albumId',
    providers: [provideTranslocoScope('gallery'), AlbumStore],
    loadComponent: () => import('./album.page').then((m) => m.AlbumPage),
    children: [
      { path: '', pathMatch: 'full', children: [] },
      {
        path: 'photos/:id',
        canDeactivate: [keepUnsaved],
        providers: [ViewerStore, PhotoFacesStore],
        loadComponent: () => import('./viewer.page').then((m) => m.ViewerPage),
      },
    ],
  },
  {
    matcher: overviewMatcher,
    providers: [provideTranslocoScope('gallery')],
    loadComponent: () => import('./overview.page').then((m) => m.OverviewPage),
  },
  {
    path: 'map',
    providers: [provideTranslocoScope('gallery')],
    loadComponent: () => import('./map.page').then((m) => m.MapPage),
    children: [
      { path: '', pathMatch: 'full', children: [] },
      {
        path: 'photos/:id',
        canDeactivate: [keepUnsaved],
        providers: [ViewerStore, PhotoFacesStore],
        loadComponent: () => import('./viewer.page').then((m) => m.ViewerPage),
      },
    ],
  },
  {
    path: '',
    providers: [provideTranslocoScope('gallery')],
    loadComponent: () => import('./timeline.page').then((m) => m.TimelinePage),
    children: [
      { path: '', pathMatch: 'full', children: [] },
      {
        path: 'photos/:id',
        canDeactivate: [keepUnsaved],
        providers: [ViewerStore, PhotoFacesStore],
        loadComponent: () => import('./viewer.page').then((m) => m.ViewerPage),
      },
    ],
  },
];
