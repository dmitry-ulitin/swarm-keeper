// Test helpers for the gallery feature (not exported from the library).
import { readFileSync } from 'node:fs';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import type { Album, HoldingAlbum, Person, TimelineItem } from '../data-access';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { type Bounds, MAP_ENGINE, type MapEngine, type MapEvents, type MapView } from '../ui';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
  'gallery/en': json('src/i18n/gallery/en.json'),
  'gallery/ru': json('src/i18n/gallery/ru.json'),
};

class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return of(files[path] ?? {});
  }
}
export const fileLoader = { provide: TRANSLOCO_LOADER, useClass: FileLoader };

export const tile = (
  id: string,
  sortAt: string,
  change: Partial<TimelineItem> = {},
): TimelineItem => ({
  id,
  kind: 'photo',
  status: 'ready',
  width: 300,
  height: 200,
  durationMs: null,
  takenAt: null,
  sortAt,
  originalName: `${id}.jpg`,
  canDelete: true,
  visibility: 'family',
  canChangeVisibility: true,
  favorite: false,
  pictureVersion: 0,
  ...change,
});

/** Template text left after removing markup, interpolations and control flow: must be empty. */
export function literalText(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/@let\s[^;]*;/g, '')
    .replace(/\{\{[\s\S]*?\}\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/@(?:else\s+if|[a-z]+)\s*(\((?:[^()]|\([^()]*\))*\))?\s*\{/gi, '')
    .replace(/[{}]/g, '')
    .trim();
}

export const FEATURE = '../../libs/web/features/gallery/src/feature';
export const UI = '../../libs/web/features/gallery/src/ui';

export const anAlbum = (id: string, change: Partial<Album> = {}): Album => ({
  id,
  title: `Album ${id}`,
  visibility: 'family',
  authorId: 'me',
  coverAssetId: null,
  coverPictureVersion: 0,
  count: 0,
  ownPrivateCount: 0,
  createdAt: '2026-12-01T10:00:00.000Z',
  canEdit: true,
  canDelete: true,
  canAdd: true,
  canChangeVisibility: true,
  linkOpen: false,
  canOpenLink: true,
  canCloseLink: true,
  ...change,
});

export const aPerson = (id: string, change: Partial<Person> = {}): Person => ({
  id,
  name: id,
  ...{ surname: null, firstName: null, middleName: null, birthDate: null, deathDate: null },
  ...{ documentCount: 0, photoCount: 0, faceId: null, faceVersion: 0, userId: null },
  ...change,
});

/** `HidePhotos` as the pages find it: the test says which albums the photos are in. */
export class FakeHider {
  /** What the question gives; null: it was cancelled. */
  albums: HoldingAlbum[] | null = [];
  mayAdd = true;
  ask = vi.fn<(ids: readonly string[]) => Promise<HoldingAlbum[] | null>>(async () => this.albums);
  putBack = vi.fn<(albums: readonly HoldingAlbum[], ids: readonly string[]) => Promise<void>>(
    async () => undefined,
  );
  canPutBack = (albums: readonly HoldingAlbum[]) => this.mayAdd || albums.length === 0;
}

/** `PictureTurns` as the viewer finds it: the test says how far each photo is turned. */
export class FakeTurns {
  private readonly turning = signal<Record<string, { angle: number; busy: boolean }>>({});
  private failed: (id: string) => void = () => undefined;
  readonly press = vi.fn();
  readonly follow = vi.fn();
  readonly flush = vi.fn();
  readonly retry = vi.fn();
  angle = (id: string) => this.turning()[id]?.angle ?? 0;
  busy = (id: string) => this.turning()[id]?.busy ?? false;
  onFailed = (listener: (id: string) => void) => (this.failed = listener);
  turn(id: string, angle: number, busy = angle > 0): void {
    this.turning.update((all) => ({ ...all, [id]: { angle, busy } }));
  }
  fail(id: string): void {
    this.turn(id, 0);
    this.failed(id);
  }
}

type Style = Parameters<MapEngine['restyle']>[0];

/** A map that draws nothing, as jsdom has no WebGL: the test moves it and sees what is on it. */
export class FakeMap implements MapEngine {
  events!: MapEvents;
  /** What it opened at; null: it was never asked for. */
  at: MapView | Bounds | null = null;
  styles: Style[] = [];
  readonly pins = new Map<HTMLElement, readonly [number, number]>();
  readonly went: (MapView | Bounds)[] = [];
  destroyed = 0;
  now: MapView = { zoom: 5, latitude: 46, longitude: 9 };
  seen: Bounds = { west: 0, south: 40, east: 20, north: 50 };
  /** What the map waits for before it is there. */
  loading: Promise<void> = Promise.resolve();

  readonly provider = {
    provide: MAP_ENGINE,
    useValue: async (_: HTMLElement, at: MapView | Bounds, style: Style, events: MapEvents) => {
      this.events = events;
      this.at = at;
      this.styles.push(style);
      await this.loading;
      return this;
    },
  };
  view = () => this.now;
  area = () => this.seen;
  cover = () => undefined;
  destroy = () => void this.destroyed++;
  go(to: MapView | Bounds): void {
    this.went.push(to);
  }
  pin(element: HTMLElement, latitude: number, longitude: number) {
    this.pins.set(element, [latitude, longitude]);
    return () => void this.pins.delete(element);
  }
  restyle(style: Style): void {
    this.styles.push(style);
  }
  move(now: MapView, seen = this.seen): void {
    this.now = now;
    this.seen = seen;
    this.events.moved();
  }
}

/** What a screen reader says of an icon: nothing when it is hidden from it. */
export const spoken = (icon: Element | null | undefined): string | null =>
  icon?.getAttribute('role') === 'img' && icon.getAttribute('aria-hidden') !== 'true'
    ? icon.getAttribute('aria-label')
    : null;
