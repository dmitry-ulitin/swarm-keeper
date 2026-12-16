import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { familyGuard, permissionGuard } from '@swarm-keeper/web-core';

/** `/settings/family`: the Family tab of the app's settings layout. */
export const FAMILY_ROUTES: Routes = [
  {
    path: '',
    canMatch: [familyGuard, permissionGuard('member', 'create')],
    providers: [provideTranslocoScope('family')],
    loadComponent: () => import('./members.page').then((m) => m.MembersPage),
  },
];
