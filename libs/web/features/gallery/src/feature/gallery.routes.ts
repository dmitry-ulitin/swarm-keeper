import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { TimelineStore } from '../data-access';

/** `/`, the timeline: a child of the signed-in shell (which holds authGuard). */
export const GALLERY_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    providers: [provideTranslocoScope('gallery'), TimelineStore],
    loadComponent: () => import('./timeline.page').then((m) => m.TimelinePage),
  },
];
