import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';

/** Profile, Appearance and Security: tabs of the app's `/settings` layout. */
export const SETTINGS_ROUTES: Routes = [
  {
    path: '',
    providers: [provideTranslocoScope('settings')],
    children: [
      {
        path: 'profile',
        loadComponent: () => import('./profile.page').then((m) => m.ProfilePage),
      },
      {
        path: 'appearance',
        loadComponent: () => import('./appearance.page').then((m) => m.AppearancePage),
      },
      {
        path: 'security',
        loadComponent: () => import('./security.page').then((m) => m.SecurityPage),
      },
    ],
  },
];
