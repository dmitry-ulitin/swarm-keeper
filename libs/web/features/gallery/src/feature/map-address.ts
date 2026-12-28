import { Location } from '@angular/common';
import { DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, type Params, Router } from '@angular/router';
import type { MapView } from '../ui';
import { pathOf } from './photos-place';

/** The map rests this long before its position goes into the address. */
const REST_MS = 300;
/** `info` of the map's own changes of the address: nobody goes anywhere. */
export const MAP_STEP = 'map-step';
const MAP_PATH = '/map';
const MAX_ZOOM = 18;
const VIEW = /^(\d{1,2}(?:\.\d+)?)\/(-?\d{1,2}(?:\.\d+)?)\/(-?\d{1,3}(?:\.\d+)?)$/;

/** Reads `<zoom>/<latitude>/<longitude>`; null: it is something else. */
export function parseView(text: string | null): MapView | null {
  const parts = VIEW.exec(text ?? '');
  if (!parts) return null;
  const [zoom, latitude, longitude] = parts.slice(1).map(Number) as [number, number, number];
  if (zoom > MAX_ZOOM || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { zoom, latitude, longitude };
}

export function viewText({ zoom, latitude, longitude }: MapView): string {
  // The map goes around the world; the place is the same.
  const around = longitude - 360 * Math.floor((longitude + 180) / 360);
  return [zoom.toFixed(1), latitude.toFixed(4), around.toFixed(4)]
    .map((number) => Number(number) + 0)
    .join('/');
}

/**
 * What the map keeps in its address: its position once it rests, and what is open. All in place,
 * so that Back leaves the map at once. Create it in an injection context.
 */
export class MapAddress {
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  /** A position not written yet. */
  private view: string | null = null;
  private rest: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart) this.leaving(event);
      // A photo over the map has been closed.
      if (event instanceof NavigationEnd && this.rest === undefined) this.write();
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.rest));
  }

  /** The map has come to rest there, unless it goes on at once. */
  moved(view: MapView): void {
    this.view = viewText(view);
    clearTimeout(this.rest);
    this.rest = setTimeout(() => {
      this.rest = undefined;
      this.write();
    }, REST_MS);
  }

  /** Changes parts of the address; null takes one away. */
  set(queryParams: Params): void {
    void this.router.navigate([MAP_PATH], {
      queryParams,
      queryParamsHandling: 'merge',
      replaceUrl: true,
      info: MAP_STEP,
    });
  }

  private write(): void {
    // Over the map a photo is open: its address waits.
    if (this.view === null || pathOf(this.router.url) !== MAP_PATH) return;
    const view = this.view;
    this.view = null;
    if (this.router.parseUrl(this.router.url).queryParams['view'] !== view) this.set({ view });
  }

  private isNear(url: string): boolean {
    return 'near' in this.router.parseUrl(url).queryParams;
  }

  private forget(): void {
    clearTimeout(this.rest);
    this.rest = undefined;
    this.view = null;
  }

  /** Somebody goes elsewhere before the map has rested: Back is to find it where it was. */
  private leaving({ url, navigationTrigger }: NavigationStart): void {
    if (pathOf(url) === MAP_PATH) {
      // On the way to a photo's place: where the map was must not take the place of where it goes.
      if (this.isNear(url) && !this.isNear(this.router.url)) this.forget();
      return;
    }
    clearTimeout(this.rest);
    this.rest = undefined;
    // On Back and Forward the entry has changed already.
    if (this.view === null || navigationTrigger !== 'imperative') return;
    if (pathOf(this.router.url) !== MAP_PATH) return;
    const here = this.router.parseUrl(this.location.path());
    here.queryParams = { ...here.queryParams, view: this.view };
    this.location.replaceState(this.router.serializeUrl(here), '', this.location.getState());
  }
}
