import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';

/** `/settings/family`: the Family tab of the app's settings layout. */
export const FAMILY_ROUTES: Routes = [
  {
    path: '',
    providers: [provideTranslocoScope('family')],
    // Open to every member; with no active family it says so.
    loadComponent: () => import('./family.page').then((m) => m.FamilyPage),
  },
];
