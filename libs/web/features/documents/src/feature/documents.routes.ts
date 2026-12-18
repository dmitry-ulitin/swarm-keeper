import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { familyGuard } from '@swarm-keeper/web-core';
import { DocumentsStore } from '../data-access';

/** `/documents`, a child of the signed-in shell (which holds authGuard). */
export const DOCUMENTS_ROUTES: Routes = [
  {
    path: '',
    canMatch: [familyGuard],
    // The list keeps its filters and scroll while a document is open, and dies with the section.
    providers: [provideTranslocoScope('documents'), DocumentsStore],
    children: [
      {
        path: '',
        loadComponent: () => import('./documents.page').then((m) => m.DocumentsPage),
      },
    ],
  },
];
