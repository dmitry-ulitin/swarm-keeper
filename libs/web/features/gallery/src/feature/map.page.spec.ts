import { Location } from '@angular/common';
import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import {
  AppearanceService,
  AuthService,
  PeopleApi,
  UploadHub,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it, vi } from 'vitest';
import {
  MapApi,
  type MapBounds,
  type MapCircle,
  type MapPlace,
  MapStore,
  type MonthView,
  type TimelineFilter,
  TimelineStore,
} from '../data-access';
import { MapPage } from './map.page';
import { FEATURE, FakeMap, fileLoader, literalText } from './testing';

@Component({ template: '' })
class Elsewhere {}

const ITALY: MapBounds = { west: 9, south: 45, east: 10, north: 46 };
const LECCO: MapBounds = { west: 9.3, south: 45.8, east: 9.4, north: 45.9 };
const circle = (place: string, change: Partial<MapCircle> = {}): MapCircle => ({
  ...{ place, latitude: 46, longitude: 9, count: 5, assetId: 'a' },
  ...change,
});
const placeOf = (bounds: MapBounds | null, count = 5): MapPlace => ({
  ...{ count: bounds ? count : 0, town: null, region: null, country: null },
  ...{ towns: [], otherTowns: 0, bounds },
});

function fakeStore() {
  const shown = signal<TimelineFilter | null>(null);
  return {
    shown,
    circles: signal<MapCircle[]>([circle('8.1.1')]),
    placed: signal(5),
    unplaced: signal(284),
    bounds: signal<MapBounds | null>(ITALY),
    loaded: signal(true),
    ready: signal(true),
    error: signal(false),
    apply: vi.fn((filter: TimelineFilter) => shown.set(filter)),
    look: vi.fn(),
    load: vi.fn(),
  };
}

/** The photos of the open place: as many as there are in `count`. */
function fakeTimeline() {
  const count = signal(5);
  return {
    count,
    months: computed(
      () =>
        [
          { month: '2024-08', photos: count(), videos: 0, ratio: 5, items: [], status: 'idle' },
        ] as unknown as MonthView[],
    ),
    loaded: signal(true),
    error: signal(false),
    revealing: signal(null),
    revealed: vi.fn(),
    apply: vi.fn<(filter: TimelineFilter) => void>(),
    want: vi.fn(),
    retry: vi.fn(),
    load: vi.fn(),
  };
}

async function render(
  url: string,
  o: {
    lang?: 'en' | 'ru';
    family?: boolean;
    set?: (store: ReturnType<typeof fakeStore>) => void;
    place?: (place: string, query?: object) => Promise<MapPlace>;
  } = {},
) {
  const [store, timeline, map] = [fakeStore(), fakeTimeline(), new FakeMap()];
  o.set?.(store);
  const api = { place: vi.fn(o.place ?? (async () => placeOf(LECCO))) };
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
      { provide: MapApi, useValue: api },
      { provide: PeopleApi, useValue: { list: async () => ({ people: [] }) } },
      {
        provide: AuthService,
        useValue: {
          activeFamily: () => (o.family === false ? null : { id: 'f1' }),
          permissions: () => ['asset:read', 'asset:create'],
          personal: () => false,
        },
      },
    ],
  });
  TestBed.overrideComponent(MapPage, {
    set: {
      providers: [
        { provide: MapStore, useValue: store },
        { provide: TimelineStore, useValue: timeline },
      ],
    },
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const harness = await RouterTestingHarness.create('/before');
  const settle = async () => {
    await harness.fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await harness.fixture.whenStable();
  };
  document.body.append(harness.fixture.nativeElement);
  await harness.navigateByUrl(url);
  await settle();
  const el = harness.routeNativeElement!;
  const get = (hook: string) => el.querySelector<HTMLElement>(`[data-test="${hook}"]`);
  const router = TestBed.inject(Router);
  const params = () => router.parseUrl(router.url).queryParams;
  const circleAt = (place: string) => el.querySelector<HTMLElement>(`[data-place="${place}"]`)!;
  return { store, timeline, map, api, el, get, circleAt, router, params, settle };
}

describe('MapPage', () => {
  it('opens where everything fits, and looks at what is on the screen', async () => {
    const { store, map, params } = await render('/map');
    expect(map.at).toEqual(ITALY);
    expect(store.look).toHaveBeenLastCalledWith(map.seen, map.now.zoom);
    expect(params()).toEqual({});
  });

  it('waits for the counts before that, and stays where it is after', async () => {
    const { store, map, settle } = await render('/map', {
      set: (s) => {
        s.loaded.set(false);
        s.bounds.set(null);
      },
    });
    expect(map.at).toBeNull();
    store.bounds.set(ITALY);
    store.loaded.set(true);
    await settle();
    expect(map.at).toEqual(ITALY);
    store.bounds.set(LECCO);
    await settle();
    expect(map.went).toEqual([]);
  });

  it('opens at the position of its address at once', async () => {
    const { map } = await render('/map?view=14/46.0103/9.2837', {
      set: (s) => s.loaded.set(false),
    });
    expect(map.at).toEqual({ zoom: 14, latitude: 46.0103, longitude: 9.2837 });
  });

  it('opens at the place it comes with, else where everything fits', async () => {
    const { map, api } = await render('/map?place=8.1.1&q=sea');
    expect(map.at).toEqual(LECCO);
    expect(api.place.mock.calls[0]).toEqual(['8.1.1', { q: 'sea' }]);
    TestBed.resetTestingModule();
    const { map: other } = await render('/map?place=8.1.1', {
      place: () => Promise.reject(new Error('offline')),
    });
    expect(other.at).toEqual(ITALY);
  });

  it('writes the position after a move, and Back leaves the map', async () => {
    const { map, params, settle } = await render('/map?q=sea');
    map.move({ zoom: 7, latitude: 1, longitude: 2 });
    await vi.waitFor(() => expect(params()).toEqual({ q: 'sea', view: '7/1/2' }));
    const location = TestBed.inject(Location);
    location.back();
    await vi.waitFor(() => expect(location.path()).toBe('/before'));
    await settle();
  });

  it('`near` opens the circle that holds it', async () => {
    const { params, store, settle } = await render('/map?near=24.65536.65536&view=14/46/9', {
      set: (s) => {
        s.ready.set(false);
        s.circles.set([circle('8.2.2'), circle('8.1.1')]);
      },
    });
    // Those shown may still be of another part of the map.
    expect(params()['near']).toBeDefined();
    store.ready.set(true);
    await settle();
    expect(params()).toEqual({ place: '8.1.1', view: '14/46/9' });
  });

  it.each(['24.1.1', 'nonsense'])('`near=%s` goes away when no circle holds it', async (near) => {
    const { params } = await render(`/map?near=${near}&view=14/46/9`);
    expect(params()).toEqual({ view: '14/46/9' });
  });

  it('"no place" is dropped on arrival', async () => {
    const { params, store } = await render('/map?place=none&kind=photo');
    expect(params()).toEqual({ kind: 'photo' });
    expect(store.shown()?.kind).toBe('photo');
  });

  it('another search moves the map to what is found, another condition does not', async () => {
    const { store, map, router, settle } = await render('/map?view=3/1/1&q=sea');
    expect(map.went).toEqual([]);
    store.bounds.set(LECCO);
    await router.navigateByUrl('/map?view=3/1/1&q=sea&kind=photo');
    await settle();
    expect(store.shown()?.kind).toBe('photo');
    expect(map.went).toEqual([]);
    await router.navigateByUrl('/map?view=3/1/1&q=lake&kind=photo');
    await settle();
    expect(map.went).toEqual([LECCO]);
    // Nothing found: nowhere to go.
    store.bounds.set(null);
    await router.navigateByUrl('/map?view=3/1/1&q=nowhere');
    await settle();
    expect(map.went).toHaveLength(1);
  });

  it('counts what has no place, and leads to it with the other conditions', async () => {
    const { store, get, settle } = await render('/map?kind=photo&view=3/1/1&at=2020&place=8.1.1');
    expect(get('no-place')!.textContent?.trim()).toBe('No place: 284 photos');
    expect(get('no-place')!.getAttribute('href')).toBe('/?kind=photo&place=none');
    store.unplaced.set(0);
    await settle();
    expect(get('no-place')).toBeNull();
  });

  it('an archive without photos is for the timeline to explain', async () => {
    const { router } = await render('/map', {
      set: (s) => {
        s.placed.set(0);
        s.unplaced.set(0);
        s.bounds.set(null);
      },
    });
    expect(router.url).toBe('/');
  });

  it('photos without coordinates: says why the map is empty', async () => {
    const { get, map } = await render('/map', {
      lang: 'ru',
      set: (s) => {
        s.placed.set(0);
        s.bounds.set(null);
      },
    });
    expect(get('map-empty')!.textContent).toContain('На карте пока пусто');
    expect(get('no-place')!.textContent?.trim()).toBe('Без места: 284 фото');
    expect(map.at).toBeNull();
  });

  it('nothing found: the message of the timeline, whose button clears everything', async () => {
    const { store, get, el, params, settle } = await render(
      '/map?q=nowhere&kind=photo&view=3/1/1',
      {
        set: (s) => {
          s.placed.set(0);
          s.unplaced.set(0);
          s.bounds.set(null);
        },
      },
    );
    expect(get('map-empty')).toBeNull();
    store.apply.mockImplementation((filter) => {
      store.placed.set(5);
      store.shown.set(filter);
    });
    el.querySelector<HTMLElement>('sk-nothing-matches button')!.click();
    await settle();
    expect(params()).toEqual({ view: '3/1/1' });
  });

  it('no map on the server, or a browser without it: a message instead of the map', async () => {
    const { map, get, el, settle } = await render('/map');
    map.events.failed('file');
    await settle();
    expect(get('map-failed')!.textContent).toContain('The map is not installed on the server.');
    expect(el.querySelector('sk-map-canvas')).toBeNull();
    expect(get('no-place')).not.toBeNull();
    TestBed.resetTestingModule();
    const other = await render('/map');
    other.map.events.failed('browser');
    await other.settle();
    expect(other.get('map-failed')!.textContent).toContain('This browser cannot show the map.');
  });

  it('a map or circles that could not be read are read again on Retry', async () => {
    const { map, store, get, settle } = await render('/map');
    map.events.failed('read');
    await settle();
    map.at = null;
    get('map-retry')!.click();
    await settle();
    expect(map.at).toEqual(ITALY);
    store.error.set(true);
    await settle();
    get('map-reload')!.click();
    expect(store.load).toHaveBeenCalledOnce();
  });

  it('files dropped on the map are uploaded', async () => {
    const { el } = await render('/map');
    const enqueue = vi.spyOn(TestBed.inject(UploadHub), 'enqueue').mockResolvedValue(1);
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(drop, { dataTransfer: { files: [file], items: [] } });
    el.querySelector('[data-test="map-page"]')!.dispatchEvent(drop);
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledWith([file]));
  });

  it('without a family there is nothing to show', async () => {
    const { get, store } = await render('/map', { family: false });
    expect(get('no-family')).not.toBeNull();
    expect(store.apply).not.toHaveBeenCalled();
  });

  describe('the open place', () => {
    const esc = (on: EventTarget = document.body) =>
      on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    it('a press opens a circle, another press another one, in place', async () => {
      const { store, circleAt, params, get, timeline, api, settle } = await render('/map?q=sea');
      store.circles.set([circle('8.1.1'), circle('8.2.2')]);
      await settle();
      expect(get('map-panel')).toBeNull();
      expect(timeline.apply).not.toHaveBeenCalled();
      circleAt('8.1.1').click();
      await settle();
      expect(params()).toEqual({ q: 'sea', place: '8.1.1' });
      expect(get('map-panel')).not.toBeNull();
      expect(circleAt('8.1.1').getAttribute('aria-pressed')).toBe('true');
      expect(timeline.apply).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: 'sea', place: '8.1.1' }),
      );
      circleAt('8.2.2').click();
      await settle();
      expect(params()['place']).toBe('8.2.2');
      expect(api.place.mock.calls.map(([place]) => place)).toEqual(['8.1.1', '8.2.2']);
      const location = TestBed.inject(Location);
      location.back();
      await vi.waitFor(() => expect(location.path()).toBe('/before'));
    });

    it('the name of an earlier place is dropped', async () => {
      const answers: ((place: MapPlace) => void)[] = [];
      const { store, circleAt, get, settle } = await render('/map', {
        place: () => new Promise((resolve) => answers.push(resolve)),
      });
      store.circles.set([circle('8.1.1'), circle('8.2.2')]);
      await settle();
      circleAt('8.1.1').click();
      await settle();
      circleAt('8.2.2').click();
      await settle();
      const town = (en: string) => ({ ...placeOf(LECCO), town: { en, ru: en } });
      answers[1]!(town('Second'));
      await settle();
      answers[0]!(town('First'));
      await settle();
      expect(get('panel-title')!.textContent?.trim()).toBe('Second');
    });

    it('closes by its button, which gives the focus back, by Escape and by the empty map', async () => {
      const { circleAt, get, map, params, settle } = await render('/map');
      const open = async () => {
        circleAt('8.1.1').click();
        await settle();
        expect(params()).toEqual({ place: '8.1.1' });
      };
      await open();
      get('panel-close')!.click();
      await settle();
      expect(params()).toEqual({});
      expect(get('map-panel')).toBeNull();
      expect(document.activeElement).toBe(circleAt('8.1.1'));
      await open();
      esc();
      await settle();
      expect(params()).toEqual({});
      await open();
      map.events.pressed();
      await settle();
      expect(params()).toEqual({});
    });

    it('Escape for a photo over the map, a field or a menu leaves the panel', async () => {
      const { router, params, settle, el } = await render('/map?place=8.1.1');
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      document.body.append(menu);
      esc(menu);
      menu.remove();
      esc(el.querySelector('input')!);
      await router.navigateByUrl('/map/photos/a?place=8.1.1');
      esc();
      await settle();
      expect(params()).toEqual({ place: '8.1.1' });
    });

    it('zooming leaves it alone and marks every circle with some of its photos', async () => {
      const { store, circleAt, api, timeline, map, settle } = await render('/map?place=8.1.1');
      const [asked, applied] = [api.place.mock.calls.length, timeline.apply.mock.calls.length];
      store.circles.set([circle('9.2.2'), circle('9.3.3_4.4'), circle('9.4.4')]);
      map.move({ zoom: 6, latitude: 46, longitude: 9 });
      await settle();
      const marked = ['9.2.2', '9.3.3_4.4', '9.4.4'].map((place) =>
        circleAt(place).getAttribute('aria-pressed'),
      );
      expect(marked).toEqual(['true', 'true', 'false']);
      expect(api.place).toHaveBeenCalledTimes(asked);
      expect(timeline.apply).toHaveBeenCalledTimes(applied);
    });

    it('another condition narrows it, and closes it when nothing is left', async () => {
      const { router, get, api, params, settle } = await render('/map?place=8.1.1', {
        place: async (_, query) => placeOf('favorite' in query! ? null : LECCO),
      });
      await router.navigateByUrl('/map?place=8.1.1&kind=photo');
      await settle();
      expect(api.place).toHaveBeenLastCalledWith('8.1.1', { kind: 'photo' });
      expect(get('map-panel')).not.toBeNull();
      await router.navigateByUrl('/map?place=8.1.1&favorite=yes');
      await settle();
      expect(params()).toEqual({ favorite: 'yes' });
      expect(get('map-panel')).toBeNull();
    });

    it('Zoom in brings the map to its photos', async () => {
      const { get, map } = await render('/map?place=8.1.1&view=3/1/1');
      get('panel-zoom')!.click();
      expect(map.went).toEqual([LECCO]);
    });

    it('a pressed circle that the panel would push off the map is brought back', async () => {
      const { circleAt, map, settle } = await render('/map');
      circleAt('8.1.1').click();
      await settle();
      // The map has become narrower.
      map.move(map.now, { west: 10, south: 40, east: 15, north: 50 });
      expect(map.went).toEqual([{ ...map.now, latitude: 46, longitude: 9 }]);
      map.move(map.now, { west: 10, south: 40, east: 15, north: 50 });
      expect(map.went).toHaveLength(1);
    });

    it('photos that leave it or come into it are counted again, once', async () => {
      const { store, timeline, api, settle } = await render('/map?place=8.1.1&view=3/1/1');
      const asked = api.place.mock.calls.length;
      expect(store.load).not.toHaveBeenCalled();
      timeline.count.set(4);
      await settle();
      expect(store.load).toHaveBeenCalledOnce();
      expect(api.place).toHaveBeenCalledTimes(asked + 1);
      // The server says otherwise: it is not asked for ever.
      await settle();
      expect(store.load).toHaveBeenCalledOnce();
      timeline.count.set(5);
      await settle();
      expect(api.place).toHaveBeenCalledTimes(asked + 1);
    });

    it('"Show on map" of a photo over the map goes to that place', async () => {
      const { router, store, map, params, settle } = await render('/map?view=3/1/1');
      await router.navigateByUrl('/map/photos/a?view=3/1/1');
      await router.navigateByUrl('/map?near=24.65536.65536&view=14/46/9');
      await settle();
      expect(map.went).toEqual([{ zoom: 14, latitude: 46, longitude: 9 }]);
      // The circles known are still those of where the map was.
      expect(params()['near']).toBeDefined();
      map.move({ zoom: 14, latitude: 46, longitude: 9 });
      store.circles.set([circle('8.1.1')]);
      await settle();
      expect(params()['place']).toBe('8.1.1');
      expect(params()['near']).toBeUndefined();
    });
  });

  it('has no text of its own in the template', () =>
    expect(literalText(`${FEATURE}/map.page.html`)).toBe(''));
});
