import { Location } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type HeldPlace, keepPlace, openingPlace } from './photos-place';

let current: HeldPlace | null = null;
let opened: (HeldPlace | null)[] = [];

@Component({ selector: 'sk-page', template: '' })
class Page {
  constructor() {
    opened.push(openingPlace());
    keepPlace(() => current);
  }
}
@Component({ selector: 'sk-other', template: '' })
class Other {}

describe('the place on the photos pages', () => {
  let harness: RouterTestingHarness;
  let location: Location;

  beforeEach(async () => {
    current = null;
    opened = [];
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'page', component: Page },
          { path: 'photos/:id', component: Other },
          { path: 'other', component: Other },
        ]),
      ],
    });
    harness = await RouterTestingHarness.create();
    TestBed.inject(Router).setUpLocationChangeListener();
    location = TestBed.inject(Location);
  });

  it.each([
    ['/page?at=2021', { at: '2021', part: null }],
    ['/page?at=2021-08', { at: '2021-08', part: null }],
    ['/page', null],
    ['/page?at=2021-13', null],
    ['/page?at=x', null],
    ['/page?at=', null],
  ])('%s opens at %o', async (url, place) => {
    await harness.navigateByUrl(url);
    expect(opened).toEqual([place]);
  });

  const back = async () => {
    const before = opened.length;
    location.back();
    await vi.waitFor(() => expect(opened.length).toBe(before + 1));
  };

  it('Back opens at the place left, before the one in the address', async () => {
    await harness.navigateByUrl('/page?at=2021');
    current = { at: '1985-07', part: 0.25 };
    await harness.navigateByUrl('/other');
    await back();
    expect(opened.at(-1)).toEqual({ at: '1985-07', part: 0.25 });
    expect(TestBed.inject(Router).url).toBe('/page?at=2021');
  });

  it('keeps what else the entry holds', async () => {
    await harness.navigateByUrl('/page');
    location.replaceState('/page', '', { ...(location.getState() as object), mark: 1 });
    current = { at: '1985', part: 0 };
    await harness.navigateByUrl('/other');
    await back();
    expect(location.getState()).toMatchObject({ mark: 1, held: { at: '1985', part: 0 } });
  });

  it('the next page does not open at the place of the one before', async () => {
    await harness.navigateByUrl('/page?at=2021');
    current = { at: '1985', part: 0.5 };
    await harness.navigateByUrl('/other');
    await harness.navigateByUrl('/page');
    expect(opened.at(-1)).toBeNull();
  });

  it('holds nothing when there is no place, or when only the address changes or a photo opens', async () => {
    await harness.navigateByUrl('/page');
    const held = () => (location.getState() as { held?: HeldPlace } | null)?.held;
    current = { at: '1985', part: 0 };
    const replace = vi.spyOn(location, 'replaceState');
    await harness.navigateByUrl('/page?favorite=yes');
    await TestBed.inject(Router).navigateByUrl('/photos/a');
    expect(replace.mock.calls.filter(([, , state]) => state?.held)).toEqual([]);
    expect(held()).toBeUndefined();
  });
});
