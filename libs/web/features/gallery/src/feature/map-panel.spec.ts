import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type MapPlace, NO_FILTER, TimelineApi, TimelineStore } from '../data-access';
import type { Bounds } from '../ui';
import { MapPanel } from './map-panel';
import { FEATURE, fileLoader, literalText, tile } from './testing';

const VARENNA = { en: 'Varenna', ru: 'Варенна' };
const LOMBARDY = { en: 'Lombardy', ru: 'Ломбардия' };
const ITALY = { en: 'Italy', ru: 'Италия' };
const COMO = { en: 'Como', ru: 'Комо' };
const BOUNDS = { west: 9, south: 45, east: 10, north: 46 };
const POINT = { west: 9, south: 45, east: 9, north: 45 };
const aPlace = (change: Partial<MapPlace> = {}): MapPlace => ({
  ...{ count: 48, town: VARENNA, region: LOMBARDY, country: ITALY },
  ...{ towns: [], otherTowns: 0, bounds: BOUNDS },
  ...change,
});

/** Three months of twelve photos each. */
const MONTHS = ['2025-06', '2024-08', '2021-07'];
const EACH = 12;
class FakeTimeline {
  gone = new Set<string>();
  page = (month: string) =>
    Array.from({ length: EACH }, (_, i) =>
      tile(`${month}-${i}`, `${month}-02T10:00:00.000`),
    ).filter(({ id }) => !this.gone.has(id));
  summary = vi.fn(async () => ({
    months: MONTHS.map((month) => {
      const { length } = this.page(month);
      return { month, photos: length, videos: 0, ratio: length * 1.5 };
    }),
  }));
  monthPage = vi.fn(async (month: string) => ({ items: this.page(month), nextCursor: null }));
  asset = vi.fn(async (id: string) => tile(id, `${id.slice(0, 7)}-02T10:00:00.000`));
}

@Component({
  imports: [MapPanel],
  template: `<sk-map-panel
    [cells]="cells()"
    [place]="place()"
    [failed]="failed()"
    [focused]="focused()"
    (closed)="closed()"
    (zoomed)="zoomed($event)"
    (retried)="retried()"
  />`,
})
class Host {
  readonly cells = signal('8.1.1');
  readonly place = signal<MapPlace | null>(aPlace());
  readonly failed = signal(false);
  readonly focused = signal(false);
  readonly closed = vi.fn();
  readonly zoomed = vi.fn<(to: Bounds) => void>();
  readonly retried = vi.fn();
}

async function render(
  o: { place?: MapPlace | null; lang?: 'en' | 'ru'; focused?: boolean; api?: FakeTimeline } = {},
) {
  const api = o.api ?? new FakeTimeline();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([{ path: '**', children: [] }]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      TimelineStore,
      { provide: TimelineApi, useValue: api },
      { provide: AuthService, useValue: { personal: () => false, permissions: () => [] } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  await TestBed.inject(Router).navigateByUrl('/map?q=sea&place=8.1.1&view=3/1/1&at=2020');
  const store = TestBed.inject(TimelineStore);
  store.apply({ ...NO_FILTER, q: 'sea', place: '8.1.1' });
  const fixture = TestBed.createComponent(Host);
  const host = fixture.componentInstance;
  if (o.place !== undefined) host.place.set(o.place);
  host.focused.set(o.focused ?? false);
  document.body.append(fixture.nativeElement);
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const get = (hook: string) => el.querySelector<HTMLElement>(`[data-test="${hook}"]`);
  const said = (hook: string) => get(hook)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const scroller = get('map-panel')!;
  const scroll = async (to: number) => {
    scroller.scrollTop = to;
    scroller.dispatchEvent(new Event('scroll'));
    await settle();
  };
  return { api, store, host, el, get, said, settle, scroll, scroller };
}

describe('MapPanel', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  });
  afterEach(() => vi.restoreAllMocks());

  it.each<[string, Partial<MapPlace>, 'en' | 'ru', string, string | null, string | null]>([
    ['a town', {}, 'en', 'Varenna', 'Lombardy, Italy', null],
    ['a town in Russian', {}, 'ru', 'Варенна', 'Ломбардия, Италия', null],
    [
      'a region with its towns',
      { town: null, towns: [COMO, VARENNA].map((name) => ({ name, count: 1 })), otherTowns: 1 },
      'en',
      'Lombardy',
      'Italy',
      'Como, Varenna and 1 more place',
    ],
    [
      'the same in Russian',
      { town: null, towns: [COMO, VARENNA].map((name) => ({ name, count: 1 })), otherTowns: 2 },
      'ru',
      'Ломбардия',
      'Италия',
      'Комо, Варенна и ещё 2 места',
    ],
    [
      'nothing shared',
      { town: null, region: null, country: null, towns: [{ name: COMO, count: 1 }] },
      'en',
      'Several places',
      null,
      'Como',
    ],
    [
      'no name at all',
      { town: null, region: null, country: null },
      'ru',
      'Без названия',
      null,
      null,
    ],
  ])('is titled: %s', async (_, change, lang, title, under, towns) => {
    const { said } = await render({ place: aPlace(change), lang });
    expect([said('panel-title'), said('panel-under'), said('panel-towns')]).toEqual([
      ...[title, under, towns],
    ]);
    expect(said('panel-count')).toBe(lang === 'ru' ? '48 фото' : '48 photos');
  });

  it('Zoom in goes to where the photos are, and is not there for a point', async () => {
    const { host, get, settle } = await render();
    get('panel-zoom')!.click();
    expect(host.zoomed).toHaveBeenCalledWith(BOUNDS);
    host.place.set(aPlace({ bounds: POINT }));
    await settle();
    expect(get('panel-zoom')).toBeNull();
  });

  it('Show in timeline keeps the search, the conditions and the place', async () => {
    const { get } = await render();
    expect(get('panel-timeline')!.getAttribute('href')).toBe('/?q=sea&place=8.1.1');
  });

  it('has a button to close, and takes the focus when asked to', async () => {
    const { host, get } = await render({ focused: true });
    expect(document.activeElement).toBe(get('panel-title'));
    get('panel-close')!.click();
    expect(host.closed).toHaveBeenCalledOnce();
  });

  it('lists months newest first and reads the next one as it comes near', async () => {
    const { api, el, scroll } = await render();
    const names = () => Array.from(el.querySelectorAll('.name')).map((n) => n.textContent?.trim());
    expect(names()[0]).toBe('June 2025');
    const read = () => api.monthPage.mock.calls.map(([month]) => month);
    expect(read()).not.toContain('2021-07');
    await scroll(1200);
    expect(read()).toEqual(MONTHS);
    expect(names().at(-1)).toBe('July 2021');
  });

  it('tiles are small whatever size is chosen, fill the width and have no rings', async () => {
    localStorage.setItem('sk.tile-size', 'large');
    const { el, get } = await render();
    const rows = Array.from(el.querySelectorAll<HTMLElement>('.row'));
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) expect(parseFloat(row.style.blockSize)).toBeLessThanOrEqual(120);
    const link = get('photo-link')!;
    expect(link.getAttribute('href')).toBe(
      '/map/photos/2025-06-0?q=sea&place=8.1.1&view=3%2F1%2F1&at=2020',
    );
    expect(el.querySelector('sk-group-ring')).toBeNull();
    expect(el.querySelector('[data-test="tile-select"]')).toBeNull();
    localStorage.removeItem('sk.tile-size');
  });

  it('a month that failed offers Retry, and so does the whole list', async () => {
    const api = new FakeTimeline();
    api.monthPage.mockRejectedValueOnce(new Error('offline'));
    const { get, settle, el } = await render({ api });
    get('month-retry')!.click();
    await settle();
    expect(get('month-failed')).toBeNull();
    expect(el.querySelectorAll('[data-test="photo-link"]').length).toBeGreaterThan(0);
  });

  it('a name that could not be read offers Retry, and the photos are there', async () => {
    const { host, get, settle } = await render({ place: null });
    expect(get('panel-failed')).toBeNull();
    host.failed.set(true);
    await settle();
    get('panel-retry')!.click();
    expect(host.retried).toHaveBeenCalledOnce();
    expect(get('photo-link')).not.toBeNull();
  });

  it('goes to the photo seen last, reading its month', async () => {
    const { store, scroller, settle } = await render();
    await store.reveal('2021-07-5');
    await settle();
    expect(scroller.scrollTop).toBeGreaterThan(500);
    expect((document.activeElement as HTMLElement).dataset['id']).toBe('2021-07-5');
  });

  it('another place starts from its top', async () => {
    const { host, scroll, scroller, settle } = await render();
    await scroll(1200);
    host.cells.set('8.2.2');
    await settle();
    expect(scroller.scrollTop).toBe(0);
  });

  it('has no text of its own in the template', () =>
    expect(literalText(`${FEATURE}/map-panel.html`)).toBe(''));
});
