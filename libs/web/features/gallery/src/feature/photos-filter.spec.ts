import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  AppearanceService,
  AuthService,
  PeopleApi,
  TagsApi,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MapApi, type MapPlace } from '../data-access';
import type { Level } from '../ui';
import { MAP_STEP } from './map-address';
import { PhotosFilter, SEARCH_MS } from './photos-filter';

@Component({ template: '' })
class Page {
  readonly filter = new PhotosFilter(signal<Level>('months'));
}
@Component({ template: '' })
class Other {}

const places = vi.fn<(place: string, query?: object) => Promise<MapPlace>>();

async function open(url: string) {
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([
        { path: 'months', component: Page },
        { path: 'photos/:id', component: Other },
      ]),
      { provide: AuthService, useValue: { personal: () => false, activeFamily: () => null } },
      { provide: PeopleApi, useValue: {} },
      { provide: TagsApi, useValue: {} },
      { provide: MapApi, useValue: { place: places } },
    ],
  });
  const harness = await RouterTestingHarness.create();
  const { filter } = await harness.navigateByUrl(url, Page);
  const router = TestBed.inject(Router);
  return { filter, router, navigate: vi.spyOn(router, 'navigate') };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('PhotosFilter: the search', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  it('asks once typing rests, in place and without the place on the page', async () => {
    const { filter, router, navigate } = await open('/months?kind=photo&at=2020');
    for (const text of ['д', 'да', 'дача ']) {
      filter.type(text);
      expect(filter.text()).toBe(text);
      await pass(SEARCH_MS - 1);
    }
    expect(navigate).not.toHaveBeenCalled();
    await pass(1);
    expect(navigate).toHaveBeenCalledOnce();
    expect(navigate.mock.lastCall![1]).toMatchObject({ replaceUrl: true });
    const params = router.parseUrl(router.url).queryParams;
    expect(params).toEqual({ kind: 'photo', q: 'дача' });
    // What is typed stays as typed.
    expect(filter.text()).toBe('дача ');
    expect(filter.value().q).toBe('дача');
    expect(SEARCH_MS).toBe(300);
  });

  it('a space more asks for nothing', async () => {
    const { filter, navigate } = await open('/months?q=дача');
    expect(filter.text()).toBe('дача');
    filter.type('дача ');
    await pass(SEARCH_MS);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('Enter asks at once, and not again later', async () => {
    const { filter, router, navigate } = await open('/months');
    filter.type('море');
    filter.searchNow();
    await pass(0);
    expect(router.parseUrl(router.url).queryParams).toEqual({ q: 'море' });
    await pass(SEARCH_MS);
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('the answer to an earlier text does not overwrite what is being typed', async () => {
    const { filter } = await open('/months');
    filter.type('мо');
    filter.searchNow();
    filter.type('море');
    await pass(1);
    expect(filter.value().q).toBe('мо');
    expect(filter.text()).toBe('море');
    await pass(SEARCH_MS);
    expect(filter.value().q).toBe('море');
  });

  it('the filter and the search are cleared apart, or together', async () => {
    const { filter, router } = await open('/months?kind=photo&q=дача');
    const params = () => router.parseUrl(router.url).queryParams;
    filter.clear();
    await pass(1);
    expect(params()).toEqual({ q: 'дача' });
    filter.change({ key: 'favorite', value: 'yes' });
    await pass(1);
    filter.type('дача лето');
    filter.clearSearch();
    expect(filter.text()).toBe('');
    await pass(SEARCH_MS);
    expect(params()).toEqual({ favorite: 'yes' });
    filter.type('море');
    await pass(SEARCH_MS);
    expect(params()).toEqual({ favorite: 'yes', q: 'море' });
    filter.type('море и');
    filter.clearAll();
    await pass(SEARCH_MS);
    expect(params()).toEqual({});
    expect(filter.text()).toBe('');
  });

  it('a condition changed while a search waits keeps both', async () => {
    const { filter, router, navigate } = await open('/months');
    filter.type('дача');
    filter.change({ key: 'kind', value: 'video' });
    await pass(SEARCH_MS);
    expect(router.parseUrl(router.url).queryParams).toEqual({ kind: 'video', q: 'дача' });
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('does not come after somebody who went elsewhere', async () => {
    const { filter, router, navigate } = await open('/months?q=лето');
    filter.type('лето 20');
    await pass(SEARCH_MS - 100);
    // A tile of what was found before.
    const gone = router.navigateByUrl('/photos/a?q=лето');
    expect(filter.text()).toBe('лето');
    await pass(SEARCH_MS);
    await gone;
    expect(router.url).toContain('/photos/a');
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('PhotosFilter: a place', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    places.mockReset();
  });
  afterEach(() => void vi.useRealTimers());

  const both = (en: string, ru: string) => ({ en, ru });
  const answer = (known: Partial<MapPlace>): MapPlace => ({
    ...{ count: 2, town: null, region: null, country: null },
    ...{ towns: [], otherTowns: 0, bounds: null },
    ...known,
  });
  const varenna = answer({ town: both('Varenna', 'Варенна'), country: both('Italy', 'Италия') });

  it('has a name once it is read, whatever else is asked for', async () => {
    let say!: (place: MapPlace) => void;
    places.mockReturnValue(new Promise((resolve) => (say = resolve)));
    const { filter } = await open('/months?place=3.1.2&kind=photo');
    const place = () => filter.conditions().find(({ key }) => key === 'place');
    expect(place()).toEqual({ key: 'place', value: '3.1.2' });
    say(varenna);
    await pass(0);
    expect(place()).toEqual({ key: 'place', value: '3.1.2', label: 'Varenna' });
    TestBed.inject(AppearanceService).setLang('ru');
    expect(place()).toMatchObject({ label: 'Варенна' });
    filter.change({ key: 'kind', value: null });
    await pass(1);
    TestBed.tick();
    await pass(1);
    // Of all the photos there: the same place is called the same under any condition.
    expect(places.mock.calls).toEqual([['3.1.2']]);
  });

  it.each([
    [{ towns: [{ name: both('Como', 'Комо'), count: 1 }] }, 'gallery.map.several'],
    [{}, 'gallery.map.unnamed'],
  ])('may be several, or have no name', async (known, called) => {
    places.mockResolvedValue(answer(known));
    const { filter } = await open('/months?place=3.1.2');
    TestBed.tick();
    await pass(0);
    expect(filter.conditions()).toEqual([{ key: 'place', value: '3.1.2', called }]);
  });

  it('can be taken off when its name cannot be read', async () => {
    places.mockRejectedValue(new Error('offline'));
    const { filter, router } = await open('/months?place=3.1.2&q=дача');
    TestBed.tick();
    await pass(0);
    const [condition] = filter.conditions();
    expect(condition).toEqual({ key: 'place', value: '3.1.2' });
    filter.remove(condition!);
    await pass(1);
    expect(router.parseUrl(router.url).queryParams).toEqual({ q: 'дача' });
  });

  it('needs no name when it is none', async () => {
    const { filter } = await open('/months?place=none');
    TestBed.tick();
    await pass(0);
    expect(filter.conditions()).toEqual([{ key: 'place', value: 'none' }]);
    expect(places).not.toHaveBeenCalled();
  });
});

describe('PhotosFilter: on the map', () => {
  @Component({ template: '' })
  class MapPage {
    readonly filter = new PhotosFilter(signal<Level>('map'));
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    places.mockReset();
  });
  afterEach(() => void vi.useRealTimers());

  async function openMap(url: string) {
    TestBed.configureTestingModule({
      providers: [
        provideWebCore(),
        provideRouter([{ path: 'map', component: MapPage }]),
        { provide: AuthService, useValue: { personal: () => false, activeFamily: () => null } },
        { provide: PeopleApi, useValue: {} },
        { provide: TagsApi, useValue: {} },
        { provide: MapApi, useValue: { place: places } },
      ],
    });
    const harness = await RouterTestingHarness.create();
    const { filter } = await harness.navigateByUrl(url, MapPage);
    const router = TestBed.inject(Router);
    return { filter, router, params: () => router.parseUrl(router.url).queryParams };
  }

  it('the place is what is open and no condition: it is not listed, named or cleared', async () => {
    const { filter, params } = await openMap(
      '/map?place=3.1.2&kind=photo&q=sea&at=2020&view=3/1/1',
    );
    TestBed.tick();
    expect(filter.conditions().map(({ key }) => key)).toEqual(['kind']);
    expect(places).not.toHaveBeenCalled();
    filter.clear();
    await pass(1);
    // The month to go back to and the position stay too.
    expect(params()).toEqual({ place: '3.1.2', q: 'sea', at: '2020', view: '3/1/1' });
    filter.clearAll();
    await pass(1);
    expect(params()).toEqual({ place: '3.1.2', at: '2020', view: '3/1/1' });
  });

  it('a step of the map itself does not stop what is being typed', async () => {
    const { filter, router, params } = await openMap('/map');
    filter.type('se');
    await router.navigate([], { queryParams: { view: '3/1/1' }, info: MAP_STEP });
    filter.type('sea');
    await pass(SEARCH_MS);
    expect(params()).toEqual({ q: 'sea', view: '3/1/1' });
  });
});
