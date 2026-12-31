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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NO_FILTER,
  OverviewStore,
  type TimelineFilter,
  type TimelineMonth,
  yearsOf,
} from '../data-access';
import { overviewMatcher } from './gallery.routes';
import { OverviewPage } from './overview.page';
import { FEATURE, aPerson, fileLoader, literalText } from './testing';

const month = (name: string, photos: number, videos = 0): TimelineMonth => ({
  month: name,
  photos,
  videos,
  ratio: photos,
});
const MONTHS = [month('2021-08', 160), month('2021-06', 70, 2), month('1978-05', 4)];
const COVERS = new Map([
  ['2021', { assetId: 'y21', pictureVersion: 3 }],
  ['2021-08', { assetId: 'm2108', pictureVersion: 0 }],
  ['1978', { assetId: 'y78', pictureVersion: 0 }],
]);

@Component({ selector: 'sk-timeline-stub', template: '' })
class Timeline {}

function fakeStore(given: TimelineMonth[]) {
  const months = signal(given);
  const shown = signal<TimelineFilter | null>(null);
  return {
    months,
    shown,
    years: computed(() => yearsOf(months())),
    covers: signal<typeof COVERS>(COVERS),
    loaded: signal(true),
    error: signal(false),
    coversError: signal(false),
    apply: vi.fn((filter: TimelineFilter) => shown.set(filter)),
    load: vi.fn(),
    retryCovers: vi.fn(),
  };
}

const VALYA = '01980000-0000-7000-8000-000000000001';
const PETR = '01980000-0000-7000-8000-000000000002';

let scrolled: { what: string; block?: ScrollLogicalPosition }[] = [];

async function render(
  url: string,
  o: { months?: TimelineMonth[]; loading?: boolean; lang?: 'en' | 'ru'; family?: boolean } = {},
) {
  const store = fakeStore(o.months ?? MONTHS);
  store.loaded.set(!o.loading);
  let made = 0;
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([
        { path: '', pathMatch: 'full', component: Timeline },
        { matcher: overviewMatcher, component: OverviewPage },
      ]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      {
        provide: PeopleApi,
        useValue: { list: async () => ({ people: [aPerson(VALYA, { name: 'Valya' })] }) },
      },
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
  TestBed.overrideComponent(OverviewPage, {
    set: {
      providers: [
        {
          provide: OverviewStore,
          useFactory: () => {
            made++;
            return store;
          },
        },
      ],
    },
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const harness = await RouterTestingHarness.create();
  const settle = async () => {
    await harness.fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await harness.fixture.whenStable();
  };
  document.body.append(harness.fixture.nativeElement);
  await harness.navigateByUrl(url);
  await settle();
  const el = harness.routeNativeElement!;
  const cards = (kind: 'year' | 'month') =>
    Array.from(el.querySelectorAll<HTMLElement>(`[data-test="${kind}-card"] a`));
  const texts = (all: Element[]) => all.map((a) => a.textContent!.replace(/\s+/g, ' ').trim());
  const get = (hook: string) => el.querySelector<HTMLElement>(`[data-test="${hook}"]`);
  const router = TestBed.inject(Router);
  return { harness, store, el, cards, texts, get, router, settle, made: () => made };
}

describe('OverviewPage', () => {
  beforeEach(() => {
    scrolled = [];
    HTMLElement.prototype.scrollIntoView = function (o?: boolean | ScrollIntoViewOptions) {
      const what = this.closest<HTMLElement>('[data-key]')?.dataset['key'] ?? this.textContent!;
      scrolled.push({ what: what.trim(), block: (o as ScrollIntoViewOptions).block });
    };
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  });
  afterEach(() => {
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    vi.restoreAllMocks();
  });

  it('years: a tile per year with its counts and cover, leading to its months', async () => {
    const { el, store, cards, texts } = await render('/years');
    expect(store.apply).toHaveBeenCalledExactlyOnceWith(NO_FILTER);
    expect(el.querySelector('h1')?.textContent).toBe('Photos');
    expect(texts(cards('year'))).toEqual(['2021 230 photos 2 videos', '1978 4 photos']);
    expect(cards('year').map((a) => a.getAttribute('href'))).toEqual([
      '/months?at=2021',
      '/months?at=1978',
    ]);
    expect(cards('year')[0]!.querySelector('img')?.getAttribute('src')).toBe(
      '/api/v1/assets/y21/thumb?size=512&v=3',
    );
    expect(cards('month')).toEqual([]);
  });

  it('months: tiles under year headings, leading to the timeline', async () => {
    const { el, cards, texts } = await render('/months');
    expect(texts(Array.from(el.querySelectorAll('h2')))).toEqual(['2021', '1978']);
    expect(texts(cards('month'))).toEqual([
      'August 2021 160 photos',
      'June 2021 70 photos 2 videos',
      'May 1978 4 photos',
    ]);
    expect(cards('month')[0]!.getAttribute('href')).toBe('/?at=2021-08');
    // No preview yet: an icon.
    expect(cards('month')[1]!.querySelector('mat-icon')).not.toBeNull();
  });

  it('speaks Russian', async () => {
    const { cards, texts } = await render('/months', { lang: 'ru' });
    expect(texts(cards('month'))[0]).toBe('Август 2021 160 фото');
  });

  it('keeps the filter in every link, and applies it', async () => {
    const { store, cards, get } = await render('/months?favorite=yes&at=1978');
    expect(store.apply).toHaveBeenCalledExactlyOnceWith({ ...NO_FILTER, favorite: 'yes' });
    expect(cards('month')[0]!.getAttribute('href')).toBe('/?favorite=yes&at=2021-08');
    expect(get('level-years')!.getAttribute('href')).toContain('favorite=yes');
  });

  it('a condition taken off keeps the level and drops the place', async () => {
    const { get, router, store, settle } = await render('/months?favorite=yes&kind=photo&at=1978');
    get('filter-chip-favorite')!.click();
    await settle();
    expect(router.url).toBe('/months?kind=photo');
    expect(store.apply).toHaveBeenLastCalledWith({ ...NO_FILTER, kind: 'photo' });
  });

  it('tags: applied, kept in the links, and taken off', async () => {
    const query = `tag=${encodeURIComponent('Дача, лето')}&tag=C%2B%2B`;
    const { store, cards, el, router, settle } = await render(`/months?${query}`);
    expect(store.apply).toHaveBeenCalledExactlyOnceWith({
      ...NO_FILTER,
      tag: ['Дача, лето', 'C++'],
    });
    const link = new URL(cards('month')[0]!.getAttribute('href')!, 'http://x');
    expect(link.searchParams.getAll('tag')).toEqual(['Дача, лето', 'C++']);
    el.querySelector<HTMLElement>('[data-test="filter-chip-tag"]')!.click();
    await settle();
    expect(router.parseUrl(router.url).queryParamMap.getAll('tag')).toEqual(['C++']);
  });

  it('people: applied, kept in the links, and taken off one by one', async () => {
    const { store, cards, el, router, settle } = await render(`/months?person=${VALYA},${PETR}`);
    expect(store.apply).toHaveBeenCalledExactlyOnceWith({ ...NO_FILTER, person: [VALYA, PETR] });
    const link = new URL(cards('month')[0]!.getAttribute('href')!, 'http://localhost');
    expect(link.searchParams.get('person')).toBe(`${VALYA},${PETR}`);
    const chips = Array.from(el.querySelectorAll<HTMLElement>('[data-test="filter-chip-person"]'));
    expect(chips.map((chip) => chip.textContent!.trim())).toEqual(['Valya', 'Unknown person']);
    chips[1]!.click();
    await settle();
    expect(router.url).toBe(`/months?person=${VALYA}`);
    expect(store.apply).toHaveBeenLastCalledWith({ ...NO_FILTER, person: [VALYA] });
  });

  it('shows captions before the covers arrive', async () => {
    const { store, cards, settle } = await render('/years');
    store.covers.set(new Map());
    await settle();
    expect(cards('year')[0]!.querySelector('img')).toBeNull();
    store.covers.set(COVERS);
    await settle();
    expect(cards('year')[0]!.querySelector('img')).not.toBeNull();
  });

  it('covers failed: a note with Try again, and the tiles still lead on', async () => {
    const { store, cards, get, settle } = await render('/years');
    expect(get('covers-failed')).toBeNull();
    store.coversError.set(true);
    await settle();
    expect(get('covers-failed')!.textContent).toContain("Couldn't load the covers.");
    expect(cards('year')).toHaveLength(2);
    get('covers-retry')!.click();
    expect(store.retryCovers).toHaveBeenCalledOnce();
  });

  it('counts failed: the timeline’s message with Try again', async () => {
    const { store, el, get, settle } = await render('/years', { months: [], loading: true });
    store.error.set(true);
    await settle();
    expect(el.querySelector('[role="alert"]')!.textContent).toContain("Couldn't load the photos.");
    expect(get('timeline-none')).toBeNull();
    el.querySelector<HTMLElement>('[role="alert"] button')!.click();
    expect(store.load).toHaveBeenCalledOnce();
  });

  it('nothing matches: says so, and Clear filter stays on the level', async () => {
    const { store, get, router, settle } = await render('/months?favorite=yes', { months: [] });
    expect(get('timeline-none')).not.toBeNull();
    // The counts without the filter are on their way: not an empty archive.
    store.apply.mockImplementation(() => undefined);
    get('none-clear')!.click();
    await settle();
    expect(router.url).toBe('/months');
    expect(document.activeElement).toBe(get('filter')!);
  });

  it('a search finds here too, and goes along to the photos', async () => {
    const { store, get, cards, router, settle } = await render('/years?at=1978');
    const field = get('photo-search') as HTMLInputElement;
    field.value = 'дача';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(router.parseUrl(router.url).queryParams).toEqual({ q: 'дача' });
    expect(store.apply).toHaveBeenLastCalledWith({ ...NO_FILTER, q: 'дача' });
    const link = new URL(cards('year')[0]!.getAttribute('href')!, 'http://x');
    expect(link.searchParams.get('q')).toBe('дача');
  });

  it('another search starts from the newest tiles', async () => {
    const { router, settle } = await render('/months?at=1978');
    vi.mocked(window.scrollTo).mockClear();
    await router.navigateByUrl('/months?q=дача');
    await settle();
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
    vi.mocked(window.scrollTo).mockClear();
    await router.navigateByUrl('/months?q=дача&kind=photo');
    await settle();
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it('nothing found: says so and stays, whatever the level', async () => {
    const { store, get, router, settle } = await render('/years?q=дача', { months: [] });
    expect(get('timeline-none')!.textContent).toContain('Nothing found for “дача”');
    store.apply.mockImplementation(() => undefined);
    get('none-clear')!.click();
    await settle();
    expect(router.url).toBe('/years');
    expect(document.activeElement).toBe(get('photo-search'));
  });

  it('an empty archive goes to the timeline, whose message it is', async () => {
    const { router } = await render('/years', { months: [] });
    expect(router.url).toBe('/');
  });

  it('switching between Years and Months keeps the page and reads nothing again', async () => {
    const { get, cards, store, router, settle, made } = await render('/years');
    get('level-months')!.focus();
    get('level-months')!.click();
    await settle();
    expect(router.url).toContain('/months');
    expect(cards('month')).toHaveLength(3);
    expect(get('level-months')!.getAttribute('aria-current')).toBe('page');
    expect(document.activeElement).toBe(get('level-months'));
    expect([made(), store.apply.mock.calls.length]).toEqual([1, 1]);
  });

  describe('opens at the place in the address', () => {
    it.each([
      ['/months?at=1978', [{ what: '1978', block: 'start' }]],
      ['/months?at=2021-06', [{ what: '2021-06', block: 'center' }]],
      // Not there: the nearest older one.
      ['/months?at=2021-07', [{ what: '2021-06', block: 'center' }]],
      ['/months?at=2005', [{ what: '1978', block: 'start' }]],
      ['/years?at=1978', [{ what: '1978', block: 'start' }]],
      ['/years?at=2021-08', [{ what: '2021', block: 'start' }]],
      ['/years', []],
      ['/years?at=x', []],
    ])('%s', async (url, places) => {
      await render(url);
      expect(scrolled).toEqual(places);
    });

    it('once the counts are in, and again on the next level', async () => {
      const { store, cards, settle } = await render('/years?at=1978', { loading: true });
      expect(scrolled).toEqual([]);
      store.loaded.set(true);
      await settle();
      expect(scrolled).toEqual([{ what: '1978', block: 'start' }]);
      store.months.set([month('2026-01', 1), ...MONTHS]);
      await settle();
      expect(scrolled).toHaveLength(1);
      cards('year')[1]!.click();
      await settle();
      expect(scrolled.at(-1)).toEqual({ what: '2021', block: 'start' });
      expect(scrolled).toHaveLength(2);
    });
  });

  describe('the place left behind', () => {
    /** The tile of June 2021 is 200px tall, its top at `top`; those before it are off the screen. */
    const place = (top: number) =>
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ) {
        const june = this.dataset['key'] === '2021-06';
        return (june ? { top, bottom: top + 200, height: 200 } : { bottom: -1 }) as DOMRect;
      });

    it('is written down on leaving, with how far it was scrolled', async () => {
      const { get, router } = await render('/months');
      place(-50);
      const replaced = vi.spyOn(TestBed.inject(Location), 'replaceState');
      get('level-all')!.click();
      await vi.waitFor(() => expect(router.url).toMatch(/^\/(\?|$)/));
      expect(replaced.mock.calls.map(([, , state]) => state?.held).filter(Boolean)).toEqual([
        { at: '2021-06', part: 0.25 },
      ]);
    });

    it('Back puts its tile where it was', async () => {
      const by = vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined);
      place(500);
      const { router, settle } = await render('/years');
      await router.navigateByUrl('/months?at=1978', {
        state: { held: { at: '2021-06', part: 0.25 } },
      });
      await settle();
      expect(by).toHaveBeenCalledExactlyOnceWith({ top: 550, behavior: 'instant' });
      expect(scrolled).toEqual([]);
    });
  });

  it('Back to another filter waits for its own counts before it opens', async () => {
    const by = vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined);
    const { store, router, settle } = await render('/months?favorite=yes', {
      months: [month('2021-08', 1)],
    });
    // The counts of the whole archive are on their way; those of the favorites are still shown.
    store.apply.mockImplementation(() => undefined);
    await router.navigateByUrl('/years', { state: { held: { at: '1978', part: 0.25 } } });
    await settle();
    store.months.set(MONTHS);
    store.shown.set(NO_FILTER);
    await settle();
    expect(scrolled).toEqual([]);
    expect(by).toHaveBeenCalledOnce();
  });

  it('has no selection, tile size or scale', async () => {
    const { get } = await render('/months');
    for (const hook of ['tile-size', 'group-ring', 'timeline-scale', 'scale-handle']) {
      expect(get(hook), hook).toBeNull();
    }
  });

  it('files dropped here upload as on the timeline', async () => {
    const { get } = await render('/years');
    const enqueue = vi.spyOn(TestBed.inject(UploadHub), 'enqueue').mockResolvedValue(1);
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    const drop = Object.assign(new Event('drop', { cancelable: true }), {
      dataTransfer: { files: [file], items: [] },
    });
    get('overview')!.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledOnce());
  });

  it('says so when there is no family', async () => {
    const { store, get } = await render('/years', { family: false });
    expect(get('no-family')).not.toBeNull();
    expect(store.apply).not.toHaveBeenCalled();
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/overview.page.html`)).toBe('');
  });
});
