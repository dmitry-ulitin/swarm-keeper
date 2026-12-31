import { Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Bounds, MapCanvas, type MapCircle, type MapSpot, type MapView } from '../ui';
import { FakeMap, UI, fileLoader, literalText } from './testing';

const circle = (place: string, change: Partial<MapCircle> = {}): MapCircle => ({
  ...{ place, latitude: 46, longitude: 9, count: 48, assetId: 'a1', pictureVersion: 0 },
  ...change,
});
const START: MapView = { zoom: 5, latitude: 46, longitude: 9 };

@Component({
  imports: [MapCanvas],
  template: `@if (shown()) {
    <sk-map-canvas
      [circles]="circles()"
      [marked]="marked()"
      [start]="start"
      [lang]="lang()"
      [point]="point()"
      [label]="label()"
      (moved)="moved($event)"
      (picked)="picked($event.place)"
      (pressed)="pressed($event)"
      (failed)="failed($event)"
    />
  }`,
})
class Host {
  readonly shown = signal(true);
  readonly circles = signal<MapCircle[]>([]);
  readonly marked = signal<string[]>([]);
  readonly lang = signal<'en' | 'ru'>('en');
  readonly start = START;
  readonly moved = vi.fn<(to: { view: MapView; area: Bounds }) => void>();
  readonly picked = vi.fn<(place: string) => void>();
  readonly pressed = vi.fn<(at: MapSpot) => void>();
  readonly point = signal<MapSpot | null>(null);
  readonly label = signal<string | undefined>(undefined);
  readonly failed = vi.fn<(why: string) => void>();
  readonly map = viewChild(MapCanvas);
}

async function render(
  o: { circles?: MapCircle[]; lang?: 'en' | 'ru'; loading?: Promise<void> } = {},
) {
  const map = new FakeMap();
  if (o.loading) map.loading = o.loading;
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      map.provider,
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const fixture = TestBed.createComponent(Host);
  const host = fixture.componentInstance;
  host.circles.set(o.circles ?? []);
  host.lang.set(o.lang ?? 'en');
  document.body.append(fixture.nativeElement);
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const all = () => Array.from(el.querySelectorAll<HTMLElement>('[data-test="map-circle"]'));
  const get = (place: string) => all().find((one) => one.dataset['place'] === place)!;
  return { map, host, el, all, get, settle };
}

describe('MapCanvas', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says where it is as soon as it is there, and after every move', async () => {
    const { map, host } = await render();
    expect(map.at).toEqual(START);
    expect(host.moved.mock.calls).toEqual([[{ view: map.now, area: map.seen }]]);
    map.move({ zoom: 7, latitude: 1, longitude: 2 }, { west: 1, south: 0, east: 3, north: 2 });
    expect(host.moved).toHaveBeenLastCalledWith({ view: map.now, area: map.seen });
  });

  it('a circle is a button with a picture and a number, put where it belongs', async () => {
    const { map, all, get } = await render({
      circles: [
        circle('3.1.1', { count: 1248, pictureVersion: 3 }),
        circle('3.2.2', { assetId: null, longitude: 12 }),
      ],
    });
    const [first, second] = [get('3.1.1'), get('3.2.2')];
    expect(first.tagName).toBe('BUTTON');
    expect(first.getAttribute('aria-label')).toBe('1,248 photos and videos');
    expect(first.querySelector('img')?.getAttribute('src')).toBe(
      '/api/v1/assets/a1/thumb?size=256&v=3',
    );
    expect(first.querySelector('img')?.alt).toBe('');
    expect(first.textContent?.trim()).toBe('1,248');
    expect(second.querySelector('img')).toBeNull();
    expect(second.querySelector('mat-icon')).not.toBeNull();
    expect(all()).toEqual([first, second]);
    expect(map.pins.get(first)).toEqual([46, 9]);
    expect(map.pins.get(second)).toEqual([46, 12]);
  });

  it('speaks Russian', async () => {
    const { get, el } = await render({ circles: [circle('3.1.1')], lang: 'ru' });
    expect(get('3.1.1').getAttribute('aria-label')).toBe('48 фото и видео');
    expect(el.querySelector('[data-test="zoom-in"]')?.getAttribute('aria-label')).toBe(
      'Приблизить',
    );
  });

  it('a picture that does not load gives way to the icon', async () => {
    const { get, settle } = await render({ circles: [circle('3.1.1')] });
    get('3.1.1').querySelector('img')!.dispatchEvent(new Event('error'));
    await settle();
    expect(get('3.1.1').querySelector('img')).toBeNull();
    expect(get('3.1.1').querySelector('mat-icon')).not.toBeNull();
  });

  it('circles that go are taken off the map; one that moved is put anew', async () => {
    const { map, host, get, settle } = await render({
      circles: [circle('3.1.1'), circle('3.2.2')],
    });
    const stays = get('3.2.2');
    host.circles.set([circle('3.2.2', { latitude: 47 })]);
    await settle();
    expect([...map.pins]).toEqual([[stays, [47, 9]]]);
  });

  it('marks the open ones', async () => {
    const { host, get, settle } = await render({ circles: [circle('3.1.1'), circle('3.2.2')] });
    host.marked.set(['3.2.2']);
    await settle();
    expect(get('3.1.1').getAttribute('aria-pressed')).toBe('false');
    expect(get('3.2.2').getAttribute('aria-pressed')).toBe('true');
  });

  it('a press picks the circle, the end of a drag does not', async () => {
    const { host, get } = await render({ circles: [circle('3.1.1')] });
    const down = (x: number) =>
      get('3.1.1').dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: 0 }),
      );
    const click = (x: number, detail = 1) =>
      get('3.1.1').dispatchEvent(
        new MouseEvent('click', { bubbles: true, clientX: x, clientY: 0, detail }),
      );
    down(10);
    click(60);
    expect(host.picked).not.toHaveBeenCalled();
    down(10);
    click(12);
    expect(host.picked).toHaveBeenLastCalledWith('3.1.1');
    // By the keyboard, wherever the pointer was.
    click(0, 0);
    expect(host.picked).toHaveBeenCalledTimes(2);
  });

  it('the empty map says where it was pressed, within 180 degrees and to a hand', async () => {
    const { map, host } = await render();
    map.events.pressed({ latitude: 45.812345678, longitude: 9.1 });
    // A turn around the world farther, both ways.
    map.events.pressed({ latitude: -1, longitude: 361.5 });
    map.events.pressed({ latitude: -1, longitude: -190 });
    // Never as 1e-7.
    map.events.pressed({ latitude: 0.0000001, longitude: 180 });
    expect(host.pressed.mock.calls.map(([at]) => at)).toEqual([
      { latitude: 45.812346, longitude: 9.1 },
      { latitude: -1, longitude: 1.5 },
      { latitude: -1, longitude: 170 },
      { latitude: 0, longitude: -180 },
    ]);
  });

  it('a point is kept at its place, moves and goes; it is no button', async () => {
    const { map, host, el, settle } = await render({ circles: [circle('3.1.1')] });
    const point = () => el.querySelector<HTMLElement>('[data-test="map-point"]');
    expect(point()).toBeNull();
    host.point.set({ latitude: 1, longitude: 2 });
    await settle();
    const first = point()!;
    expect(first.tagName).toBe('SPAN');
    expect(map.pins.get(first)).toEqual([1, 2]);
    host.point.set({ latitude: 3, longitude: 4 });
    await settle();
    expect([...map.pins.values()]).toEqual([
      [46, 9],
      [3, 4],
    ]);
    host.point.set(null);
    await settle();
    expect(point()).toBeNull();
    expect([...map.pins.values()]).toEqual([[46, 9]]);
  });

  it('two on one page have names and ids of their own', async () => {
    const { host, el, settle } = await render();
    const other = TestBed.createComponent(Host);
    other.componentInstance.label.set('Map to choose a place on');
    document.body.append(other.nativeElement);
    await other.whenStable();
    await settle();
    const box = (of: HTMLElement) => of.querySelector<HTMLElement>('[data-test="map"]')!;
    const [one, two] = [box(el), box(other.nativeElement)];
    expect(one.getAttribute('aria-label')).toBe('Map of photos');
    expect(two.getAttribute('aria-label')).toBe('Map to choose a place on');
    expect(one.id).toBeTruthy();
    expect(one.id).not.toBe(two.id);
    expect(host.point()).toBeNull();
    other.nativeElement.remove();
  });

  it('the focus stays on a circle that comes again, wherever it stands then', async () => {
    const { host, get, settle } = await render({ circles: [circle('3.1.1'), circle('3.2.2')] });
    get('3.2.2').focus();
    host.circles.set([circle('3.2.2', { count: 90 }), circle('3.3.3'), circle('3.1.1')]);
    await settle();
    expect(document.activeElement).toBe(get('3.2.2'));
  });

  it('Tab goes only through the circles on the screen', async () => {
    const { map, get, settle } = await render({
      circles: [circle('3.1.1'), circle('3.2.2', { longitude: 100 })],
    });
    expect([get('3.1.1').tabIndex, get('3.2.2').tabIndex]).toEqual([0, -1]);
    map.move(map.now, { west: 440, south: 40, east: 480, north: 50 });
    await settle();
    expect([get('3.1.1').tabIndex, get('3.2.2').tabIndex]).toEqual([-1, 0]);
  });

  it('has buttons to zoom, and goes where it is told', async () => {
    const { map, host, el } = await render();
    el.querySelector<HTMLElement>('[data-test="zoom-in"]')!.click();
    el.querySelector<HTMLElement>('[data-test="zoom-out"]')!.click();
    expect(map.went).toEqual([
      { ...map.now, zoom: 6 },
      { ...map.now, zoom: 4 },
    ]);
    host.map()!.go(map.seen);
    expect(map.went.at(-1)).toEqual(map.seen);
  });

  it('follows the language and the theme', async () => {
    let change = () => undefined as void;
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: (_: string, listener: () => void) => (change = listener),
      removeEventListener: () => undefined,
    }));
    const { map, host, settle } = await render();
    expect(map.styles).toHaveLength(1);
    host.lang.set('ru');
    await settle();
    expect(JSON.stringify(map.styles[1])).toContain('name:ru');
    change();
    await settle();
    expect(map.styles).toHaveLength(3);
  });

  it('credits the data, in links that say nothing of where the person was', async () => {
    const { el } = await render();
    const links = Array.from(el.querySelectorAll<HTMLAnchorElement>('[data-test="credits"] a'));
    expect(links.map((a) => a.textContent?.trim())).toEqual([
      '© OpenStreetMap',
      'Protomaps',
      'GeoNames',
    ]);
    for (const { rel, target } of links) {
      expect([rel, target]).toEqual(['noopener noreferrer', '_blank']);
    }
  });

  it('gone while the map is still loading, it destroys it then', async () => {
    let loaded!: () => void;
    const { map, host, settle } = await render({
      loading: new Promise<void>((resolve) => (loaded = resolve)),
    });
    host.shown.set(false);
    await settle();
    expect(map.destroyed).toBe(0);
    loaded();
    await settle();
    expect(map.destroyed).toBe(1);
    expect(host.moved).not.toHaveBeenCalled();
  });

  it('is destroyed with the page', async () => {
    const { map, host, settle } = await render();
    host.shown.set(false);
    await settle();
    expect(map.destroyed).toBe(1);
  });

  it('says why there is no map', async () => {
    const { map, host } = await render();
    map.events.failed('file');
    expect(host.failed).toHaveBeenLastCalledWith('file');
    TestBed.resetTestingModule();
    const noChunk = Promise.reject(new Error('no chunk'));
    noChunk.catch(() => undefined);
    const { host: other } = await render({ loading: noChunk });
    expect(other.failed.mock.calls).toEqual([['read']]);
  });

  it('has no text of its own in the template', () =>
    expect(literalText(`${UI}/map-canvas.html`)).toBe(''));
});
