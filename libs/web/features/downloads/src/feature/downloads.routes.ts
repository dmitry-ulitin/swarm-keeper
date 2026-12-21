import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { familyGuard } from '@swarm-keeper/web-core';

/** `/settings/downloads`, a child of the settings layout (inside the signed-in shell). */
export const DOWNLOADS_ROUTES: Routes = [
  {
    path: '',
    canMatch: [familyGuard],
    providers: [provideTranslocoScope('downloads')],
    loadComponent: () => import('./downloads.page').then((m) => m.DownloadsPage),
  },
];
