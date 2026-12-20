import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { familyGuard } from '@swarm-keeper/web-core';
import { DocumentsStore } from '../data-access';

/** `/documents` and `/documents/:id`, children of the signed-in shell (which holds authGuard). */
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
      {
        path: ':id',
        loadComponent: () => import('./document.page').then((m) => m.DocumentPage),
      },
    ],
  },
];

/** `/people`: the family's people named on documents. */
export const PEOPLE_ROUTES: Routes = [
  {
    path: '',
    canMatch: [familyGuard],
    providers: [provideTranslocoScope('documents')],
    loadComponent: () => import('./people.page').then((m) => m.PeoplePage),
  },
];

/** `/tags`: the tags on documents the caller sees, renamed and merged here. */
export const TAGS_ROUTES: Routes = [
  {
    path: '',
    canMatch: [familyGuard],
    providers: [provideTranslocoScope('documents')],
    loadComponent: () => import('./tags.page').then((m) => m.TagsPage),
  },
];
