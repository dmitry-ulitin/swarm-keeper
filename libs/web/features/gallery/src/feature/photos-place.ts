import { Location } from '@angular/common';
import { inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, NavigationStart, Router } from '@angular/router';

/** A place on a photos page: a year (`YYYY`) or a month (`YYYY-MM`), and how far into it (0–1). */
export interface HeldPlace {
  at: string;
  part: number;
}

const PERIOD = /^\d{4}(-(0[1-9]|1[0-2]))?$/;

const pathOf = (url: string) => url.split(/[?#]/)[0]!;

/**
 * Where the page that is being created should open: the place it was left at, when the person came
 * Back to it, else the one its address names. Call it in an injection context.
 */
export function openingPlace(): HeldPlace | null {
  const state = inject(Location).getState() as { held?: HeldPlace } | null;
  if (state?.held) return state.held;
  const at = inject(ActivatedRoute).snapshot.queryParamMap.get('at');
  return at !== null && PERIOD.test(at) ? { at, part: 0 } : null;
}

/**
 * Writes the place into the page's entry of the browser's history when the person leaves for
 * another page, so that Back finds it. A photo opens over the page, which stays where it is.
 * Call it in an injection context.
 */
export function keepPlace(current: () => HeldPlace | null): void {
  const location = inject(Location);
  const router = inject(Router);
  router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
    // On Back and Forward the entry has changed already.
    if (!(event instanceof NavigationStart) || event.navigationTrigger !== 'imperative') return;
    const target = pathOf(event.url);
    if (target === pathOf(router.url) || target.startsWith('/photos/')) return;
    const held = current();
    if (!held) return;
    const state = location.getState() as object | null;
    location.replaceState(location.path(true), '', { ...state, held });
  });
}
