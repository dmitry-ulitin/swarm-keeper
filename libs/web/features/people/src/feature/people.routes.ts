import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { familyGuard, keepUnsaved } from '@swarm-keeper/web-core';

/** `/people`, new faces, a card, and its form, children of the signed-in shell (which holds authGuard). */
export const PEOPLE_ROUTES: Routes = [
  {
    path: '',
    canMatch: [familyGuard],
    providers: [provideTranslocoScope('people')],
    children: [
      { path: '', loadComponent: () => import('./people.page').then((m) => m.PeoplePage) },
      {
        path: 'new',
        canDeactivate: [keepUnsaved],
        loadComponent: () => import('./card-form.page').then((m) => m.CardFormPage),
      },
      // Before `:id`, or it would be somebody's card.
      {
        path: 'faces',
        loadComponent: () => import('./new-faces.page').then((m) => m.NewFacesPage),
      },
      {
        path: ':id/edit',
        canDeactivate: [keepUnsaved],
        loadComponent: () => import('./card-form.page').then((m) => m.CardFormPage),
      },
      { path: ':id', loadComponent: () => import('./card.page').then((m) => m.CardPage) },
    ],
  },
];
