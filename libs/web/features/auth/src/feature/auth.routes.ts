import type { Routes } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { guestGuard } from '@swarm-keeper/web-core';

const scope = [provideTranslocoScope('auth')];

/** Sign-in, invitation and password reset: the screens outside the signed-in shell. */
export const AUTH_ROUTES: Routes = [
  {
    path: 'login',
    canMatch: [guestGuard],
    providers: scope,
    loadComponent: () => import('./login.page').then((m) => m.LoginPage),
  },
  {
    path: 'reset-password',
    canMatch: [guestGuard],
    providers: scope,
    loadComponent: () => import('./reset-password.page').then((m) => m.ResetPasswordPage),
  },
  {
    // No guard: the page has signed-in states (accept, or another account).
    path: 'invite/:token',
    providers: scope,
    loadComponent: () => import('./invite.page').then((m) => m.InvitePage),
  },
];
