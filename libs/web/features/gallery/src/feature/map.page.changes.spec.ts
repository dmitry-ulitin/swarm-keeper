import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AuthService, PeopleApi, TagsApi, UploadHub, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FavoriteMarks,
  type FilterQuery,
  MapApi,
  type MapPlace,
  PhotoChanges,
  TagEdits,
  TimelineApi,
} from '../data-access';
import { MapPage } from './map.page';
import { FakeMap, fileLoader, tile } from './testing';

@Component({ template: '' })
class Elsewhere {}

const HERE = '8.1.1';
interface Photo {
  id: string;
  /** Null: it has not been read yet, and has no place. */
  cell: string | null;
  tags: string[];
  favorite: boolean;
}

/** The archive on the server: the page's own stores read it through their APIs. */
class Server {
  photos: Photo[] = [];
  add(id: string, change: Partial<Photo> = {}): void {
    this.photos.push({ id, cell: HERE, tags: [], favorite: false, ...change });
  }
  drop = (id: string) => (this.photos = this.photos.filter((photo) => photo.id !== id));
  found = ({ tag, favorite, place }: FilterQuery = {}) =>
    this.photos.filter(
      (photo) =>
        (tag ?? []).every((one) => photo.tags.includes(one)) &&
        (!favorite || photo.favorite) &&
        (!place || photo.cell === place),
    );
  readonly map = {
    summary: async (query: FilterQuery) => {
      const placed = this.found(query).filter(({ cell }) => cell).length;
      const bounds = placed ? { west: 9, south: 45, east: 10, north: 46 } : null;
      return { placed, unplaced: this.found(query).length - placed, bounds };
    },
    circles: async (_: unknown, __: number, query: FilterQuery) => {
      const count = this.found({ ...query, place: HERE }).length;
      return count
        ? [
            {
              place: HERE,
              count,
              latitude: 46,
              longitude: 9,
              assetId: this.photos[0]!.id,
              pictureVersion: 0,
            },
          ]
        : [];
    },
    place: async (place: string, query: FilterQuery): Promise<MapPlace> => ({
      ...{ count: this.found({ ...query, place }).length, town: null, region: null, country: null },
      ...{ towns: [], otherTowns: 0, bounds: null },
    }),
  };
  readonly timeline = {
    summary: async (query: FilterQuery) => {
      const { length } = this.found(query);
      return {
        months: length ? [{ month: '2024-08', photos: length, videos: 0, ratio: length }] : [],
      };
    },
    monthPage: async (_: string, __: string | null, query: FilterQuery) => ({
      items: this.found(query).map(({ id, favorite }) => ({
        ...tile(id, '2024-08-02T10:00:00.000'),
        favorite,
      })),
      nextCursor: null,
    }),
    asset: async (id: string) => tile(id, '2024-08-02T10:00:00.000'),
    setFavorite: vi.fn(async (ids: string[], favorite: boolean) => {
      for (const photo of this.photos) if (ids.includes(photo.id)) photo.favorite = favorite;
      return { changed: ids };
    }),
  };
  readonly tags = {
    list: async () => ({ tags: [] }),
    change: async (ids: string[], { remove }: { remove: string[] }) => {
      for (const photo of this.photos) {
        if (ids.includes(photo.id)) photo.tags = photo.tags.filter((tag) => !remove.includes(tag));
      }
      return { added: [], removed: remove.map((name) => ({ name, ids })) };
    },
  };
}

/** The page with its own stores: only the server and the drawing of the map are stand-ins. */
async function open(url: string, fill: (server: Server) => void) {
  const [server, map] = [new Server(), new FakeMap()];
  fill(server);
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([
        {
          path: 'map',
          component: MapPage,
          children: [{ path: 'photos/:id', component: Elsewhere }],
        },
        { path: '**', component: Elsewhere },
      ]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      map.provider,
      { provide: MapApi, useValue: server.map },
      { provide: TimelineApi, useValue: server.timeline },
      { provide: TagsApi, useValue: server.tags },
      { provide: PeopleApi, useValue: { list: async () => ({ people: [] }) } },
      {
        provide: AuthService,
        useValue: {
          activeFamily: () => ({ id: 'f1' }),
          permissions: () => ['asset:read', 'asset:create'],
          personal: () => false,
        },
      },
    ],
  });
  const harness = await RouterTestingHarness.create('/before');
  document.body.append(harness.fixture.nativeElement);
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
  };
  await harness.navigateByUrl('/map');
  await settle();
  const router = TestBed.inject(Router);
  await router.navigateByUrl(url);
  await settle();
  const el = harness.fixture.nativeElement as HTMLElement;
  const panel = () => el.querySelector('[data-test="map-panel"]');
  /** The number on the circle, the panel's own, and the photos in it. */
  const numbers = () => [
    el.querySelector(`[data-place="${HERE}"] .count`)?.textContent?.trim() ?? null,
    panel()?.querySelector('[data-test="panel-count"]')?.textContent?.trim() ?? null,
    panel()?.querySelectorAll('[data-test="photo-link"]').length ?? null,
  ];
  return { server, map, router, el, panel, numbers, settle };
}

describe('MapPage, when photos change', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('the last photo of a place goes to the trash and comes back without a reload', async () => {
    const { server, router, el, numbers, settle } = await open(
      `/map/photos/a?place=${HERE}`,
      (s) => {
        s.add('a');
        // Or the archive would be empty, which is the timeline's to explain.
        s.add('elsewhere', { cell: null });
      },
    );
    expect(numbers()).toEqual(['1', '1 photo', 1]);
    server.drop('a');
    TestBed.inject(PhotoChanges).tell();
    await router.navigateByUrl(`/map?place=${HERE}`);
    await settle();
    expect(router.url).not.toContain('place=');
    expect(numbers()).toEqual([null, null, null]);
    server.add('a');
    TestBed.inject(PhotoChanges).tell();
    await settle();
    expect(numbers()[0]).toBe('1');
    el.querySelector<HTMLElement>(`[data-place="${HERE}"]`)!.click();
    await settle();
    expect(numbers()).toEqual(['1', '1 photo', 1]);
  });

  it('a photo that leaves the filter stays open, and its empty place closes after it', async () => {
    const { router, panel, settle } = await open(`/map/photos/a?tag=Sea&place=${HERE}`, (s) =>
      s.add('a', { tags: ['Sea'] }),
    );
    await TestBed.inject(TagEdits).change(['a'], { add: [], remove: ['Sea'] });
    await settle();
    expect(router.url).toContain('/map/photos/a');
    await router.navigateByUrl(`/map?tag=Sea&place=${HERE}`);
    await settle();
    expect(router.url).toBe('/map?tag=Sea');
    expect(panel()).toBeNull();
  });

  it('a photo uploaded into the open place appears once it has been read', async () => {
    const { server, numbers, settle } = await open(`/map?place=${HERE}`, (s) => s.add('a'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    server.add('new', { cell: null });
    TestBed.inject(UploadHub).notifyChanged();
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(4_000);
    server.photos[1]!.cell = HERE;
    await vi.advanceTimersByTimeAsync(12_000);
    vi.useRealTimers();
    await settle();
    expect(numbers()).toEqual(['2', '2 photos', 2]);
  });

  it('a star taken off is counted when the server has it, not before', async () => {
    const { server, numbers, settle } = await open(`/map?favorite=yes&place=${HERE}`, (s) => {
      s.add('a', { favorite: true });
      s.add('b', { favorite: true });
    });
    expect(numbers()).toEqual(['2', '2 photos', 2]);
    let save!: () => void;
    const saving = new Promise<void>((resolve) => (save = resolve));
    const real = server.timeline.setFavorite.getMockImplementation()!;
    server.timeline.setFavorite.mockImplementationOnce(async (ids, favorite) => {
      await saving;
      return real(ids, favorite);
    });
    const marked = TestBed.inject(FavoriteMarks).set(['a'], false);
    await settle();
    save();
    await marked;
    await settle();
    expect(numbers()).toEqual(['1', '1 photo', 1]);
  });

  it('"Show on map" of a photo found by a search goes to its place, not to the archive', async () => {
    const { router, map, settle } = await open(`/map/photos/a?q=sea&place=${HERE}`, (s) =>
      s.add('a'),
    );
    map.went.length = 0;
    await router.navigateByUrl('/map?near=24.65536.65536&view=14/46/9');
    await settle();
    expect(map.went).toEqual([{ zoom: 14, latitude: 46, longitude: 9 }]);
    map.move({ zoom: 14, latitude: 46, longitude: 9 });
    await settle();
    expect(map.went).toHaveLength(1);
    expect(router.parseUrl(router.url).queryParams['place']).toBe(HERE);
  });

  it('"Show on map" goes to the place, though the map had not rested before the photo opened', async () => {
    const { router, map, settle } = await open(`/map?view=3/50/30&place=${HERE}`, (s) =>
      s.add('a'),
    );
    // The panel has made the map smaller, and the photo is opened at once.
    map.move({ zoom: 3, latitude: 51, longitude: 30 });
    await router.navigateByUrl(`/map/photos/a?view=3/50/30&place=${HERE}`);
    await settle();
    map.went.length = 0;
    await router.navigateByUrl('/map?near=24.65536.65536&view=14/46/9');
    await settle();
    expect(map.went).toEqual([{ zoom: 14, latitude: 46, longitude: 9 }]);
    expect(router.parseUrl(router.url).queryParams['view']).toBe('14/46/9');
  });
});
