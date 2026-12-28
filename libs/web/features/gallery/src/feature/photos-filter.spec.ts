import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AuthService, PeopleApi, TagsApi, provideWebCore } from '@swarm-keeper/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Level } from '../ui';
import { PhotosFilter, SEARCH_MS } from './photos-filter';

@Component({ template: '' })
class Page {
  readonly filter = new PhotosFilter(signal<Level>('months'));
}
@Component({ template: '' })
class Other {}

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
