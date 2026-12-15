import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { familyGuard, permissionGuard } from '@swarm-keeper/web-core';

/** `/trash`, a child of the signed-in shell (which holds authGuard). */
export const TRASH_ROUTES: Routes = [
  {
    path: '',
    canMatch: [familyGuard, permissionGuard('asset', 'delete')],
    providers: [provideTranslocoScope('trash')],
    loadComponent: () => import('./trash.page').then((m) => m.TrashPage),
  },
];
