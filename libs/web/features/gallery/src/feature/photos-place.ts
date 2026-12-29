import { Location } from '@angular/common';
import { inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, NavigationStart, Router } from '@angular/router';

/** A place on a photos page. */
export interface HeldPlace {
  /** A year (`YYYY`) or a month (`YYYY-MM`). */
  at: string;
  /** How far into it, as a part of its height; `null` when only the period is known. */
  part: number | null;
}

const PERIOD = /^\d{4}(-(0[1-9]|1[0-2]))?$/;

export const pathOf = (url: string) => url.split(/[?#]/)[0]!;

/**
 * Reads where the page should open: the place it was left at, when the person came Back to it,
 * else the one its address names. Create it in an injection context.
 */
export function placeReader(): () => HeldPlace | null {
  const location = inject(Location);
  const route = inject(ActivatedRoute);
  return () => {
    const state = location.getState() as { held?: HeldPlace } | null;
    if (state?.held) return state.held;
    const at = route.snapshot.queryParamMap.get('at');
    return at !== null && PERIOD.test(at) ? { at, part: null } : null;
  };
}

/** Where the page that is being created should open. Call it in an injection context. */
export function openingPlace(): HeldPlace | null {
  return placeReader()();
}

/**
 * The page is being opened by the switch of the levels, and not by Back to such an entry.
 * Call it in an injection context.
 */
export function wasSwitched(): boolean {
  const navigation = inject(Router).currentNavigation();
  return navigation?.trigger === 'imperative' && navigation.extras.state?.['switched'] === true;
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
