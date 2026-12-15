import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { ViewerStore } from '../data-access';

/**
 * `/`, the timeline, and `/photos/:id`, the viewer over it: a child, so the timeline stays
 * rendered and scrolled beneath. Children of the signed-in shell (which holds authGuard).
 */
export const GALLERY_ROUTES: Routes = [
  {
    path: '',
    providers: [provideTranslocoScope('gallery')],
    loadComponent: () => import('./timeline.page').then((m) => m.TimelinePage),
    children: [
      { path: '', pathMatch: 'full', children: [] },
      {
        path: 'photos/:id',
        providers: [ViewerStore],
        loadComponent: () => import('./viewer.page').then((m) => m.ViewerPage),
      },
    ],
  },
];
