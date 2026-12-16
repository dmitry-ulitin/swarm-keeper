import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';
import { Injector, inject } from '@angular/core';
import { Router } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { AuthService } from './auth.service';
import { catchError, throwError } from 'rxjs';

/**
 * 401 → /login (remembering the page), 403 TWO_FACTOR_REQUIRED → 2FA setup, any other 403 →
 * a plain "not allowed" message, and /me is reloaded: if the person was just removed from the
 * family, the app goes home, which shows their other family or none. The error always reaches
 * the caller too.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const router = inject(Router);
  const injector = inject(Injector);
  const transloco = inject(TranslocoService, { optional: true });
  return next(req).pipe(
    catchError((error: unknown) => {
      if (error instanceof HttpErrorResponse && req.url.startsWith('/api/v1/')) {
        const code = (error.error as { code?: string } | null)?.code;
        if (error.status === 401 && req.url.split('?')[0] !== '/api/v1/me') {
          void router.navigateByUrl(`/login?returnUrl=${encodeURIComponent(router.url)}`);
        } else if (error.status === 403 && code === 'TWO_FACTOR_REQUIRED') {
          void router.navigateByUrl('/settings/security');
        } else if (error.status === 403) {
          // /me itself is never rechecked, so a refusal there cannot loop.
          if (req.url.split('?')[0] !== '/api/v1/me') void recheckFamily(injector, router);
          // The snack bar loads only when needed, keeping it out of the initial bundle.
          void import('@angular/material/snack-bar').then(({ MatSnackBar }) =>
            injector
              .get(MatSnackBar)
              .open(transloco?.translate('errors.forbidden') ?? 'errors.forbidden', undefined, {
                duration: 6000,
              }),
          );
        }
      }
      return throwError(() => error);
    }),
  );
};

/** After a refusal, reloads /me; a family that is gone or changed sends the app home. */
async function recheckFamily(injector: Injector, router: Router): Promise<void> {
  const auth = injector.get(AuthService, null);
  if (!auth) return;
  const before = auth.activeFamily()?.id ?? null;
  try {
    await auth.refresh();
  } catch {
    return;
  }
  const after = auth.activeFamily()?.id ?? null;
  if (after !== before) {
    void router.navigateByUrl('/');
  }
}
