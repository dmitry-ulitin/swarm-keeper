import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';

/** `/settings/*`, a child of the signed-in shell (which holds authGuard). */
export const SETTINGS_ROUTES: Routes = [
  {
    path: '',
    providers: [provideTranslocoScope('settings')],
    loadComponent: () => import('./settings.page').then((m) => m.SettingsPage),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'appearance' },
      {
        path: 'appearance',
        loadComponent: () => import('./appearance.page').then((m) => m.AppearancePage),
      },
      {
        path: 'security',
        loadComponent: () => import('./security.page').then((m) => m.SecurityPage),
      },
      {
        path: 'family',
        loadComponent: () => import('./family.page').then((m) => m.FamilyPage),
      },
    ],
  },
];
