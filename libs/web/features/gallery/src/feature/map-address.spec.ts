import { Location } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MapAddress, parseView, viewText } from './map-address';

describe('the position in the address', () => {
  it('is a zoom, a latitude and a longitude', () => {
    expect(parseView('14/46.0103/9.2837')).toEqual({
      zoom: 14,
      latitude: 46.0103,
      longitude: 9.2837,
    });
    expect(parseView('2.5/-33/-170.1')).toEqual({ zoom: 2.5, latitude: -33, longitude: -170.1 });
    expect(viewText({ zoom: 14.26, latitude: 46.01034, longitude: 9.28374 })).toBe(
      '14.3/46.0103/9.2837',
    );
    // A turn around the world farther is the same place.
    expect(viewText({ zoom: 3, latitude: -0.00001, longitude: 369.5 })).toBe('3/0/9.5');
    expect(viewText({ zoom: 3, latitude: 0, longitude: -190 })).toBe('3/0/170');
  });

  it.each([
    null,
    '',
    '14',
    '14/46',
    '14/46/9/1',
    '19/46/9',
    '-1/46/9',
    '3/91/9',
    '3/46/181',
    'a/b/c',
    '3/ 46/9',
    '3/1e1/9',
  ])('is not %o', (text) => expect(parseView(text)).toBeNull());
});

@Component({ template: '' })
class MapStub {
  readonly address = new MapAddress();
}
@Component({ template: '' })
class Other {}

describe('MapAddress', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => void vi.useRealTimers());
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  async function open(url: string) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'before', component: Other },
          { path: 'map', component: MapStub },
          { path: '**', component: Other },
        ]),
      ],
    });
    const harness = await RouterTestingHarness.create('/before');
    const { address } = await harness.navigateByUrl(url, MapStub);
    const [router, location] = [TestBed.inject(Router), TestBed.inject(Location)];
    const params = () => router.parseUrl(location.path()).queryParams;
    return { address, router, location, params };
  }
  const at = (zoom: number) => ({ zoom, latitude: 46, longitude: 9 });

  it('is written once the map rests, and Back after ten moves leaves the map', async () => {
    const { address, params, location } = await open('/map?q=sea');
    for (let zoom = 1; zoom <= 10; zoom++) {
      address.moved(at(zoom));
      await pass(299);
      expect(params()['view']).toBe(zoom === 1 ? undefined : undefined);
    }
    await pass(1);
    expect(params()).toEqual({ q: 'sea', view: '10/46/9' });
    for (let zoom = 1; zoom <= 10; zoom++) {
      address.moved(at(zoom));
      await pass(300);
    }
    expect(params()['view']).toBe('10/46/9');
    location.back();
    await pass(0);
    expect(location.path()).toBe('/before');
  });

  it('is there for Back when the person leaves before it rests', async () => {
    const { address, router, location } = await open('/map?q=sea');
    address.moved(at(7));
    await router.navigateByUrl('/elsewhere');
    await pass(1000);
    expect(location.path()).toBe('/elsewhere');
    location.back();
    await pass(0);
    expect(location.path()).toBe('/map?q=sea&view=7%2F46%2F9');
  });

  it('changes several things at once, in place', async () => {
    const { address, params, location } = await open('/map?near=24.1.1&q=sea');
    address.set({ near: null, place: '3.1.1' });
    await pass(0);
    expect(params()).toEqual({ q: 'sea', place: '3.1.1' });
    location.back();
    await pass(0);
    expect(location.path()).toBe('/before');
  });
});
