import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';

/**
 * `/private-files/:familyId`, where the email about leaving a family leads. Inside the signed-in
 * shell, and with no family guard: the visitor has left that family, and may have no other.
 */
export const PRIVATE_FILES_ROUTES: Routes = [
  {
    path: '',
    providers: [provideTranslocoScope('downloads')],
    loadComponent: () => import('./private-files.page').then((m) => m.PrivateFilesPage),
  },
];
