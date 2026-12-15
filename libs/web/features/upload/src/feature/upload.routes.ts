import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { familyGuard, permissionGuard } from '@swarm-keeper/web-core';

/** `/upload`, a child of the signed-in shell (which holds authGuard); members and above. */
export const UPLOAD_ROUTES: Routes = [
  {
    path: '',
    canMatch: [familyGuard, permissionGuard('asset', 'create')],
    providers: [provideTranslocoScope('upload')],
    loadComponent: () => import('./upload.page').then((m) => m.UploadPage),
  },
];
