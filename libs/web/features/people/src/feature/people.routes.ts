import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { familyGuard } from '@swarm-keeper/web-core';
import { keepUnsaved } from './keep-unsaved';

/** `/people`, a card, and its form, children of the signed-in shell (which holds authGuard). */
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
      {
        path: ':id/edit',
        canDeactivate: [keepUnsaved],
        loadComponent: () => import('./card-form.page').then((m) => m.CardFormPage),
      },
      { path: ':id', loadComponent: () => import('./card.page').then((m) => m.CardPage) },
    ],
  },
];
