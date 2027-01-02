import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Location } from '@angular/common';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, RouterOutlet, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import type { AlbumNeighbors, AssetDetails, AssetNeighbors, FilterQuery } from '../data-access';
import {
  AppearanceService,
  AuthService,
  FacesApi,
  PeopleApi,
  PictureChanges,
  PictureTurns,
  TagsApi,
  UnsavedChanges,
  keepUnsaved,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { ActionSnackBar, provideIcons } from '@swarm-keeper/web-ui';
import { Subject, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AlbumStore,
  PANEL_KEY,
  PRELOAD,
  PhotoFacesStore,
  PlaceEdits,
  PlacesApi,
  TimelineApi,
  TimelineStore,
  VIEWER_POLL_MS,
  ViewerApi,
  ViewerStore,
} from '../data-access';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { FakePlacesApi, FakeTagsApi } from '../data-access/testing';
import { LeaveDescriptionDialog } from '../ui';
import { GALLERY_ROUTES } from './gallery.routes';
import { PhotoPlacing } from './photo-placing';
import { FEATURE, FakeHider, FakeTurns, anAlbum, fileLoader, literalText } from './testing';
import { ViewerPage } from './viewer.page';
import { AddToAlbum } from './add-to-album';
import { HidePhotos } from './hide-photos';

@Component({ template: '' })
class Timeline {}

@Component({ template: '<router-outlet />', imports: [RouterOutlet] })
class AlbumHost {}

const details = (id: string, change: Partial<AssetDetails> = {}): AssetDetails => ({
  id,
  kind: 'photo',
  originalName: `${id}.jpg`,
  canDelete: true,
  visibility: 'family',
  canChangeVisibility: true,
  favorite: false,
  description: null,
  tags: [],
  canDescribe: true,
  edits: { turn: 0, wanted: null, failed: false, pictureVersion: 0, width: 300, height: 200 },
  takenAt: { local: '2023-07-15T14:32:00.000', offset: 180 },
  fileModifiedAt: null,
  uploadedAt: '2026-12-01T10:00:00.000Z',
  uploadedBy: { name: 'Marina' },
  mime: 'image/jpeg',
  size: 1000,
  width: 300,
  height: 200,
  durationMs: null,
  place: null,
  camera: null,
  video: null,
  ...change,
});

class FakeApi {
  neighborsOf: Record<string, AssetNeighbors> = {
    a: { previous: null, next: 'b' },
    b: { previous: 'a', next: 'c' },
    c: { previous: 'b', next: null },
  };
  detailsOf: Record<string, () => Promise<AssetDetails>> = {};
  details = vi.fn((id: string) => this.detailsOf[id]?.() ?? Promise.resolve(details(id)));
  /** Neighbours in album `a`; an id missing here is not in the album (404). */
  albumNeighborsOf: Record<string, AlbumNeighbors> = {
    x: { previous: null, next: 'y', canRemove: true, isCover: false },
    y: { previous: 'x', next: 'z', canRemove: true, isCover: true },
    z: { previous: 'y', next: null, canRemove: false, isCover: false },
  };
  readonly tagged = new FakeTagsApi();
  readonly located = new FakePlacesApi();
  describe = vi.fn(async (id: string, description: string | null) => details(id, { description }));
  /** What is private, in the timeline's order: what a filter by it pages through. */
  own = ['a', 'b', 'c'];
  neighbors = vi.fn(async (id: string, albumId: string | null = null, query: FilterQuery = {}) => {
    if (query.visibility === 'private' || query.favorite || query.tag) {
      const has = (one: string) => query.tag?.every((tag) => this.tagged.tags[one]?.includes(tag));
      const matching = query.tag ? this.own.filter(has) : query.favorite ? this.stars : this.own;
      return {
        previous: matching.findLast((other) => other < id) ?? null,
        next: matching.find((other) => other > id) ?? null,
      };
    }
    if (albumId === null) return this.neighborsOf[id] ?? { previous: null, next: null };
    const found = this.albumNeighborsOf[id];
    if (!found) throw { status: 404, error: { code: 'NOT_FOUND', params: {} } };
    return found;
  });
  /** The caller's favorites, in the timeline's order. */
  stars: string[] = [];
  setFavorite = vi.fn(async (ids: string[], favorite: boolean) => {
    const rest = this.stars.filter((id) => !ids.includes(id));
    this.stars = favorite ? [...rest, ...ids].sort() : rest;
    return { changed: ids };
  });
  removeFromAlbum = vi.fn(async () => undefined);
  makeCover = vi.fn(async () => undefined);
  deleteAssets = vi.fn(async (ids: string[]) => ({ deleted: ids }));
  restoreAssets = vi.fn(async (ids: string[]) => ({ restored: ids, alreadyLive: [] }));
  setVisibility = vi.fn<
    (
      ids: string[],
      visibility: 'private' | 'family',
      leaveAlbums?: boolean,
    ) => Promise<{ changed: string[] }>
  >(async (ids) => ({ changed: ids }));
  setKind = vi.fn<(ids: string[], kind: 'photo' | 'document') => Promise<{ changed: string[] }>>(
    async (ids) => ({ changed: ids }),
  );
}

async function open(
  url: string,
  o: {
    api?: FakeApi;
    lang?: 'en' | 'ru';
    canEdit?: boolean;
    permissions?: string[];
    personal?: boolean;
    add?: { run: ReturnType<typeof vi.fn> };
    placing?: ReturnType<typeof vi.fn>;
    /** The timeline's filter. */
    query?: FilterQuery;
    /** The answer to whether to leave what is typed. */
    leave?: boolean;
    turns?: FakeTurns;
    hider?: FakeHider;
  } = {},
) {
  TestBed.resetTestingModule();
  const api = o.api ?? new FakeApi();
  const turns = o.turns ?? new FakeTurns();
  const hider = o.hider ?? new FakeHider();
  const undo = new Subject<void>();
  const snack = vi.fn(() => ({ onAction: () => undo, dismiss: vi.fn() }));
  const asked = vi.fn(() => ({ afterClosed: () => of(o.leave ?? false) }));
  /** The action taken on a two-action snack: its index. */
  const choice = new Subject<number>();
  const actions = vi.fn(() => choice);
  // The timeline beneath, as the viewer finds it.
  const timeline = {
    removeLocally: vi.fn(),
    refreshSummary: vi.fn(async () => undefined),
    load: vi.fn(async () => undefined),
    patchVisibility: vi.fn(),
    reveal: vi.fn(async () => undefined),
    query: signal<FilterQuery>(o.query ?? {}),
  };
  // The album page beneath, as the viewer finds it under /albums/a.
  const album = {
    album: signal(anAlbum('a', { canEdit: o.canEdit ?? true })),
    drop: vi.fn(async () => undefined),
    patchVisibility: vi.fn(),
    reloadAlbum: vi.fn(async () => undefined),
    reload: vi.fn(async () => undefined),
  };
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      provideRouter([
        { path: '', component: Timeline },
        {
          path: 'photos/:id',
          component: ViewerPage,
          providers: [ViewerStore, PhotoFacesStore],
          canDeactivate: [keepUnsaved],
        },
        // As in the app: the outlet belongs to the page beneath, which another page does not have yet.
        { path: 'elsewhere', component: Timeline },
        {
          path: 'map',
          component: AlbumHost,
          children: [
            { path: '', pathMatch: 'full', children: [] },
            {
              path: 'photos/:id',
              component: ViewerPage,
              providers: [ViewerStore, PhotoFacesStore],
              canDeactivate: [keepUnsaved],
            },
          ],
        },
        {
          path: 'beneath',
          component: AlbumHost,
          children: [
            {
              path: 'photos/:id',
              component: ViewerPage,
              providers: [ViewerStore, PhotoFacesStore],
              canDeactivate: [keepUnsaved],
            },
          ],
        },
        {
          path: 'albums/:albumId',
          component: AlbumHost,
          providers: [{ provide: AlbumStore, useValue: album }],
          children: [
            { path: '', pathMatch: 'full', children: [] },
            {
              path: 'photos/:id',
              component: ViewerPage,
              providers: [ViewerStore, PhotoFacesStore],
              canDeactivate: [keepUnsaved],
            },
          ],
        },
      ]),
      { provide: ViewerApi, useValue: api },
      { provide: PictureTurns, useValue: turns },
      { provide: TimelineApi, useValue: api },
      { provide: PRELOAD, useValue: () => undefined },
      // Who is on the photo has tests of its own (viewer-faces.spec.ts).
      {
        provide: FacesApi,
        useValue: { ofPhoto: vi.fn(async () => ({ status: 'ready', faces: [] })) },
      },
      { provide: PeopleApi, useValue: { list: vi.fn(async () => ({ people: [] })) } },
      { provide: MatSnackBar, useValue: { open: snack } },
      { provide: MatDialog, useValue: { open: asked } },
      { provide: TagsApi, useValue: api.tagged },
      { provide: PlacesApi, useValue: api.located },
      { provide: PhotoPlacing, useValue: { open: o.placing ?? vi.fn(async () => []) } },
      { provide: ActionSnackBar, useValue: { open: actions } },
      { provide: TimelineStore, useValue: timeline },
      { provide: AddToAlbum, useValue: o.add ?? { run: vi.fn(async () => null) } },
      { provide: HidePhotos, useValue: hider },
      {
        provide: AuthService,
        useValue: {
          permissions: () => o.permissions ?? ['asset:delete', 'album:create'],
          personal: () => o.personal ?? false,
        },
      },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  const router = TestBed.inject(Router);
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
  };
  await settle();
  const el = harness.routeNativeElement as HTMLElement;
  const q = (test: string) => document.querySelector(`[data-test="${test}"]`);
  const key = async (k: string, o: KeyboardEventInit = {}, on: EventTarget = document) => {
    on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...o }));
    await settle();
  };
  const remove = async () => {
    (q('viewer-delete') as HTMLElement).click();
    await settle();
  };
  const more = async () => {
    // Narrow screens keep the actions in More; the bar's buttons are there too (no CSS here).
    (q('viewer-more') as HTMLElement).click();
    await settle();
  };
  return {
    api,
    hider,
    turns,
    asked,
    harness,
    router,
    settle,
    el,
    q,
    key,
    snack,
    undo,
    actions,
    choice,
    more,
    remove,
    timeline,
    album,
  };
}

describe('ViewerPage', () => {
  afterEach(() => {
    document.documentElement.style.overflow = '';
  });

  it('→ and ← page with replaceUrl, Esc closes, I toggles the panel', async () => {
    const v = await open('/photos/b');
    const navigate = vi.spyOn(v.router, 'navigate');
    await v.key('ArrowRight');
    expect(v.router.url).toBe('/photos/c');
    expect(navigate).toHaveBeenLastCalledWith(['/photos', 'c'], {
      replaceUrl: true,
      queryParamsHandling: 'preserve',
    });
    await v.key('ArrowLeft');
    expect(v.router.url).toBe('/photos/b');
    expect(v.q('info-panel')).toBeNull();
    await v.key('i');
    expect(v.q('info-panel')).not.toBeNull();
    await v.key('I');
    expect(v.q('info-panel')).toBeNull();
    await v.key('Escape');
    expect(v.router.url).toBe('/');
  });

  it('a key pressed while the neighbours load still pages', async () => {
    const api = new FakeApi();
    let release!: () => void;
    const slow = api.neighbors.getMockImplementation()!;
    api.neighbors.mockImplementation(async (id: string) => {
      if (id === 'c') await new Promise<void>((resolve) => (release = resolve));
      return slow(id);
    });
    const v = await open('/photos/b', { api });
    await v.key('ArrowRight');
    expect(v.router.url).toBe('/photos/c');
    await v.key('ArrowLeft');
    expect(v.router.url).toBe('/photos/c');
    release();
    await v.settle();
    expect(v.router.url).toBe('/photos/b');
  });

  it('a key pressed before the next asset starts loading is not lost', async () => {
    const v = await open('/photos/a');
    const press = (k: string) =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    press('ArrowRight');
    press('ArrowLeft');
    await v.settle();
    expect(v.router.url).toBe('/photos/a');
  });

  it('arrows hide at the ends', async () => {
    const v = await open('/photos/a');
    expect(v.q('viewer-previous')).toBeNull();
    expect(v.q('viewer-next')).not.toBeNull();
    (v.q('viewer-next') as HTMLButtonElement).click();
    await v.settle();
    await v.key('ArrowRight');
    expect(v.router.url).toBe('/photos/c');
    expect(v.q('viewer-next')).toBeNull();
    expect(v.q('viewer-previous')).not.toBeNull();
  });

  it('a swipe of more than a quarter of the width pages', async () => {
    const v = await open('/photos/b');
    const stage = v.q('viewer-stage')!;
    const swipe = async (from: number, to: number) => {
      stage.dispatchEvent(
        new MouseEvent('pointerdown', { clientX: from, clientY: 300, bubbles: true }),
      );
      stage.dispatchEvent(
        new MouseEvent('pointerup', { clientX: to, clientY: 310, bubbles: true }),
      );
      await v.settle();
    };
    const quarter = window.innerWidth / 4;
    await swipe(600, 600 - quarter / 2);
    expect(v.router.url).toBe('/photos/b');
    await swipe(600, 600 - quarter - 10);
    expect(v.router.url).toBe('/photos/c');
    await swipe(100, 100 + quarter + 10);
    expect(v.router.url).toBe('/photos/b');
  });

  describe('zoom', () => {
    let sizes: ((entries: unknown[]) => void)[] = [];
    beforeEach(() => {
      sizes = [];
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: (entries: unknown[]) => void) {
            sizes.push(callback);
          }
          observe(): void {}
          disconnect(): void {}
        },
      );
    });
    afterEach(() => vi.unstubAllGlobals());

    const image = () => document.querySelector<HTMLImageElement>('[data-test="viewer-photo"]')!;
    const touchAction = () =>
      document.querySelector<HTMLElement>('[data-test="viewer-stage"]')!.style.touchAction;
    /** On a stage of 1000 by 600 a photo is 900 by 600; its original is 3000 wide. */
    async function look(o: Parameters<typeof open>[1] = {}, id = 'b') {
      const api = o.api ?? new FakeApi();
      for (const one of ['a', 'b', 'c']) {
        api.detailsOf[one] ??= async () => details(one, { width: 3000, height: 2000 });
      }
      const v = await open(`/photos/${id}`, { ...o, api });
      const load = async () => {
        for (const resized of sizes) resized([{ contentRect: { width: 1000, height: 600 } }]);
        const img = image();
        if (img) {
          Object.defineProperty(img, 'naturalWidth', { value: 1440, configurable: true });
          Object.defineProperty(img, 'naturalHeight', { value: 960, configurable: true });
          img.dispatchEvent(new Event('load'));
        }
        await v.settle();
      };
      await load();
      const width = () => Math.round(parseFloat(image().style.width || '900'));
      const send = async (type: string, x: number, y: number) => {
        image().dispatchEvent(
          new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true }),
        );
        await v.settle();
      };
      const drag = async (from: number, to: number) => {
        await send('pointerdown', from, 300);
        await send('pointermove', to, 300);
        await send('pointerup', to, 300);
      };
      const button = (name: 'in' | 'out') => v.q(`viewer-zoom-${name}`) as HTMLButtonElement | null;
      return { ...v, load, width, send, drag, button };
    }

    it('+ and = zoom in, - zooms out, 0 shows the whole photo', async () => {
      const v = await look();
      await v.key('+');
      expect(v.width()).toBe(1350);
      await v.key('=');
      expect(v.width()).toBe(2025);
      await v.key('-');
      expect(v.width()).toBe(1350);
      await v.key('0');
      expect(image().style.width).toBe('');
    });

    it('the browser keeps its own zoom, and a field its signs', async () => {
      const v = await look();
      await v.key('+', { ctrlKey: true });
      await v.key('=', { metaKey: true });
      const field = document.createElement('input');
      v.q('viewer')!.append(field);
      await v.key('+', {}, field);
      expect(v.width()).toBe(900);
    });

    it('Esc shows the whole photo first and closes second', async () => {
      const v = await look();
      await v.key('+');
      await v.key('Escape');
      expect(v.router.url).toBe('/photos/b');
      expect(v.width()).toBe(900);
      await v.key('Escape');
      expect(v.router.url).toBe('/');
    });

    it('a photo still on its way keeps a pinch from the page', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = () => new Promise(() => undefined);
      await look({ api });
      expect(touchAction()).toBe('none');
    });

    it('the original comes with the first zoom', async () => {
      const v = await look();
      expect(v.q('viewer-original')).toBeNull();
      await v.key('+');
      expect(v.q('viewer-original')?.getAttribute('src')).toBe('/api/v1/assets/b/file');
      v.q('viewer-original')!.dispatchEvent(new Event('error'));
      await v.settle();
      expect(v.q('viewer-original')).toBeNull();
      expect(v.width()).toBe(1350);
    });

    it('a wheel and a double click zoom', async () => {
      const v = await look();
      image().dispatchEvent(
        new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }),
      );
      await v.settle();
      expect(v.width()).toBe(Math.round(900 * Math.exp(0.15)));
      await v.send('dblclick', 500, 300);
      expect(v.width()).toBe(900);
      await v.send('dblclick', 500, 300);
      expect(v.width()).toBe(3000);
    });

    it('enlarged, a drag moves it, the arrows page, and the next photo is whole', async () => {
      const v = await look();
      await v.send('dblclick', 500, 300);
      const left = parseFloat(image().style.left);
      await v.drag(900, 100);
      expect(parseFloat(image().style.left)).toBeCloseTo(left - 800);
      expect(v.router.url).toBe('/photos/b');
      await v.key('ArrowRight');
      expect(v.router.url).toBe('/photos/c');
      await v.load();
      expect(v.width()).toBe(900);
      expect(v.q('viewer-original')).toBeNull();
      await v.drag(100, 900);
      expect(v.router.url).toBe('/photos/b');
    });

    it('a star keeps the zoom', async () => {
      const v = await look();
      await v.key('+');
      await v.key('f', { code: 'KeyF' });
      expect(v.width()).toBe(1350);
    });

    it('the buttons zoom, and stop at the whole photo and at the limit', async () => {
      const v = await look({ lang: 'ru' });
      const [zoomIn, zoomOut] = [v.button('in')!, v.button('out')!];
      expect(zoomIn.getAttribute('aria-label')).toBe('Приблизить');
      expect(zoomOut.getAttribute('aria-label')).toBe('Отдалить');
      const stopped = () => [zoomOut, zoomIn].map((b) => b.getAttribute('aria-disabled'));
      expect(stopped()).toEqual(['true', null]);
      zoomIn.click();
      await v.settle();
      expect(v.width()).toBe(1350);
      expect(stopped()).toEqual([null, null]);
      for (let i = 0; i < 6; i++) await v.key('+');
      expect(v.width()).toBe(6000);
      expect(stopped()).toEqual([null, 'true']);
      // The keyboard's place is not lost with it.
      expect(zoomIn.disabled).toBe(false);
    });

    it('a video and a missing photo have none of it', async () => {
      const api = new FakeApi();
      api.detailsOf['a'] = async () =>
        details('a', { kind: 'video', mime: 'video/mp4', video: { status: 'ready' } });
      api.detailsOf['b'] = () => Promise.reject({ status: 404 });
      const video = await look({ api }, 'a');
      expect(touchAction()).toBe('pan-y pinch-zoom');
      await video.key('+');
      expect(video.button('in')).toBeNull();
      expect(video.q('viewer-original')).toBeNull();
      const missing = await look({ api }, 'b');
      expect(touchAction()).toBe('pan-y pinch-zoom');
      expect(missing.button('in')).toBeNull();
    });
  });

  it('shows not available for a 404', async () => {
    const api = new FakeApi();
    api.detailsOf['gone'] = () => Promise.reject({ status: 404 });
    const v = await open('/photos/gone', { api });
    expect(v.q('viewer-missing')?.textContent).toContain("isn't available");
    expect(v.q('viewer-download')).toBeNull();
    expect(v.q('viewer-info')).toBeNull();
    expect(v.q('viewer')?.getAttribute('aria-label')).toBe('Viewer');
    (v.q('viewer-back') as HTMLButtonElement).click();
    await v.settle();
    expect(v.router.url).toBe('/');
  });

  it('shows a photo from its preview and a download link to the original', async () => {
    const v = await open('/photos/b');
    expect(v.q('viewer-photo')?.getAttribute('src')).toBe('/api/v1/assets/b/preview');
    expect(v.q('viewer-download')?.getAttribute('href')).toBe('/api/v1/assets/b/file');
    expect(v.q('viewer')?.getAttribute('role')).toBe('dialog');
    expect(v.q('viewer')?.getAttribute('aria-modal')).toBe('true');
  });

  it('the three video states: processing, playable, failed', async () => {
    const api = new FakeApi();
    const video = (status: 'processing' | 'ready' | 'failed') => async () =>
      details('v', { kind: 'video', durationMs: 1000, video: { status } });
    api.detailsOf['v'] = video('processing');
    const processing = await open('/photos/v', { api });
    expect(processing.q('viewer-video-processing')?.textContent).toContain('Video is processing');
    expect(processing.q('viewer-video')).toBeNull();

    api.detailsOf['v'] = video('ready');
    const ready = await open('/photos/v', { api });
    const el = ready.q('viewer-video') as HTMLVideoElement;
    expect(el.getAttribute('src')).toBe('/api/v1/assets/v/video');
    expect(el.getAttribute('poster')).toBe('/api/v1/assets/v/preview');
    expect(el.hasAttribute('controls')).toBe(true);

    api.detailsOf['v'] = video('failed');
    const failed = await open('/photos/v', { api, lang: 'ru' });
    expect(failed.q('viewer-video-failed')?.textContent).toContain('Скачайте');
  });

  it.each(['processing', 'failed'] as const)(
    'a poster not there yet is asked for again with a video read anew (%s), not after a star',
    async (status) => {
      const api = new FakeApi();
      const video = (now: 'processing' | 'failed') => async () =>
        details('v', { kind: 'video', durationMs: 1000, video: { status: now } });
      api.detailsOf['v'] = video('processing');
      const timers = vi.spyOn(globalThis, 'setTimeout');
      const v = await open('/photos/v', { api });
      v.q('viewer-poster')!.dispatchEvent(new Event('error'));
      await v.settle();
      expect(v.q('viewer-poster')).toBeNull();
      await v.key('f', { code: 'KeyF' });
      expect(api.setFavorite).toHaveBeenCalled();
      expect(v.q('viewer-poster')).toBeNull();
      api.detailsOf['v'] = video(status);
      const poll = timers.mock.calls.find(([, delay]) => delay === VIEWER_POLL_MS)![0];
      (poll as () => void)();
      await v.settle();
      expect(v.q('viewer-poster')).not.toBeNull();
      timers.mockRestore();
    },
  );

  it('closing tells the timeline what was shown last', async () => {
    const v = await open('/photos/b');
    await v.key('ArrowRight');
    expect(document.documentElement.style.overflow).toBe('hidden');
    v.timeline.reveal.mockImplementation(async () => {
      // The page may scroll again by then.
      expect(document.documentElement.style.overflow).toBe('');
    });
    await v.key('Escape');
    expect(v.timeline.reveal).toHaveBeenCalledExactlyOnceWith('c');
  });

  it('opened from a tile of another page, closing goes back to that page', async () => {
    const v = await open('/elsewhere');
    // The app's router listens to the browser's history from its first navigation on.
    v.router.setUpLocationChangeListener();
    await v.router.navigate(['/beneath/photos/b'], { state: { fromTimeline: true } });
    await v.settle();
    expect(v.q('viewer')).not.toBeNull();
    await v.key('Escape');
    await vi.waitFor(() => expect(v.router.url).toBe('/elsewhere'));
  });

  it('closing in an album returns focus to the tile', async () => {
    const link = document.createElement('a');
    link.href = '/albums/a/photos/x';
    link.dataset['test'] = 'photo-link';
    document.body.append(link);
    try {
      const v = await open('/albums/a/photos/x');
      expect(document.documentElement.style.overflow).toBe('hidden');
      await v.key('Escape');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(document.activeElement).toBe(link);
      expect(document.documentElement.style.overflow).toBe('');
      expect(v.timeline.reveal).not.toHaveBeenCalled();
    } finally {
      link.remove();
    }
  });

  it('every icon-only button has a tooltip', async () => {
    const v = await open('/albums/a/photos/x');
    const icons = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-test="viewer"] .mat-mdc-icon-button, [data-test="viewer"] .arrow',
      ),
    ];
    expect(icons.length).toBeGreaterThan(5);
    for (const button of icons) {
      expect(button.classList, button.dataset['test']).toContain('mat-mdc-tooltip-trigger');
    }
    v.harness.fixture.destroy();
  });

  it('no literal text in templates', () => {
    expect(literalText(`${FEATURE}/viewer.page.html`)).toBe('');
  });

  describe('turning', () => {
    const edits = {
      turn: 90,
      wanted: null,
      failed: false,
      pictureVersion: 1,
      width: 200,
      height: 300,
    } as const;
    const turned = { edits, width: 200, height: 300 };
    const click = async (v: Awaited<ReturnType<typeof open>>, test: string) => {
      (v.q(test) as HTMLElement).click();
      await v.settle();
    };
    const href = (el: Element | null) => el?.getAttribute('href');

    it('the button and R turn a photo one may describe', async () => {
      const v = await open('/photos/b');
      expect(v.q('viewer-turn')?.getAttribute('aria-label')).toBe('Turn');
      await click(v, 'viewer-turn');
      expect(v.turns.press).toHaveBeenLastCalledWith('b', details('b').edits);
      await v.key('r', { code: 'KeyR' });
      // Wherever R is on the keyboard.
      await v.key('к', { code: 'KeyR' });
      expect(v.turns.press).toHaveBeenCalledTimes(3);
      await v.key('r', { code: 'KeyR', ctrlKey: true });
      await v.key('r', { code: 'KeyR', altKey: true });
      await v.key('r', { code: 'KeyR', metaKey: true });
      await v.key('r', { code: 'KeyR', repeat: true });
      const field = document.body.appendChild(document.createElement('input'));
      await v.key('r', { code: 'KeyR' }, field);
      field.remove();
      expect(v.turns.press).toHaveBeenCalledTimes(3);
    });

    it('in More it stays open for the next press', async () => {
      const v = await open('/photos/b');
      await v.more();
      await click(v, 'more-turn');
      await click(v, 'more-turn');
      expect(v.turns.press).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['a video', { kind: 'video', video: { status: 'ready' } }],
      ['one of others, for a viewer', { canDescribe: false }],
      ['one still without its preview', { width: null, height: null }],
    ] as const)('not %s', async (_, change) => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () => details('b', change);
      const v = await open('/photos/b', { api });
      expect(v.q('viewer-turn')).toBeNull();
      await v.key('r', { code: 'KeyR' });
      expect(v.turns.press).not.toHaveBeenCalled();
    });

    it('meanwhile the picture is turned on the screen, and cannot be zoomed or downloaded', async () => {
      const v = await open('/photos/b');
      await v.key('+');
      v.turns.turn('b', 90);
      await v.settle();
      expect((v.q('viewer-photo') as HTMLElement).style.transform).toContain('rotate(90deg)');
      expect(v.q('viewer-original')).toBeNull();
      expect(v.q('viewer-zoom-in')?.getAttribute('aria-disabled')).toBe('true');
      expect(v.q('viewer-download')?.getAttribute('aria-disabled')).toBe('true');
      await v.more();
      expect(v.q('more-download')?.getAttribute('aria-disabled')).toBe('true');
    });

    it('then the new picture is there as it is', async () => {
      const api = new FakeApi();
      const v = await open('/photos/b', { api });
      v.turns.turn('b', 90);
      await v.settle();
      api.detailsOf['b'] = async () => details('b', turned);
      v.turns.turn('b', 0);
      TestBed.inject(PictureChanges).tell({ id: 'b', edits });
      await v.settle();
      const photo = v.q('viewer-photo') as HTMLElement;
      expect(photo.getAttribute('src')).toBe('/api/v1/assets/b/preview?v=1');
      expect(photo.style.transform).toBe('');
    });

    it('a turned photo has two files to download', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () => details('b', turned);
      const v = await open('/photos/b', { api });
      await click(v, 'viewer-download');
      const items = [...document.querySelectorAll('.mat-mdc-menu-panel a')];
      expect(items.map((item) => item.textContent?.trim())).toEqual([
        'Download',
        'Download original file',
      ]);
      expect(items.map(href)).toEqual(['/api/v1/assets/b/file?v=1', '/api/v1/assets/b/original']);
    });

    it('More has both too; one nobody turned has a single one', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () => details('b', turned);
      const v = await open('/photos/b', { api });
      await v.more();
      expect(href(v.q('more-download'))).toBe('/api/v1/assets/b/file?v=1');
      expect(href(v.q('more-download-original'))).toBe('/api/v1/assets/b/original');
      const plain = await open('/photos/c');
      await plain.more();
      expect(href(plain.q('more-download'))).toBe('/api/v1/assets/c/file');
      expect(plain.q('more-download-original')).toBeNull();
    });

    it('paging on and closing send the turn at once', async () => {
      const v = await open('/photos/b');
      expect(v.turns.flush).not.toHaveBeenCalled();
      await v.key('ArrowRight');
      expect(v.turns.flush.mock.calls).toEqual([['b']]);
      await v.key('Escape');
      expect(v.turns.flush.mock.calls).toEqual([['b'], ['c']]);
    });

    it('a photo whose copy is still being made is waited for', async () => {
      const api = new FakeApi();
      const wanted = { ...details('b').edits, wanted: 90 } as const;
      api.detailsOf['b'] = async () => details('b', { edits: wanted });
      const v = await open('/photos/b', { api });
      expect(v.turns.follow).toHaveBeenCalledWith('b', wanted);
    });

    it('says that it failed, and tries again', async () => {
      const v = await open('/photos/b');
      v.turns.turn('b', 90);
      v.turns.fail('b');
      await v.settle();
      expect(v.snack).toHaveBeenCalledWith("Couldn't turn the picture", 'Try again', {
        duration: 8000,
      });
      v.undo.next();
      expect(v.turns.retry).toHaveBeenCalledExactlyOnceWith('b');
    });
  });

  describe('visibility', () => {
    it('the owner sees Show to family on a private asset, Make private on a family one', async () => {
      const api = new FakeApi();
      api.detailsOf['a'] = async () => details('a', { visibility: 'private' });
      api.detailsOf['c'] = async () => details('c', { canChangeVisibility: false });
      const v = await open('/photos/a', { api, lang: 'ru' });
      expect(v.q('viewer-share')?.getAttribute('aria-label')).toBe('Показать семье');
      // A labelled outlined button, like Download.
      expect(v.q('viewer-share')?.querySelector('.label')?.textContent?.trim()).toBe(
        'Показать семье',
      );
      expect(v.q('viewer-share')?.querySelector('mat-icon')).not.toBeNull();
      // It sits to the right of Delete.
      expect(
        v.q('viewer-delete')!.compareDocumentPosition(v.q('viewer-share')!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(v.q('viewer-hide')).toBeNull();
      const b = await open('/photos/b', { api });
      expect(b.q('viewer-hide')?.getAttribute('aria-label')).toBe('Make private');
      expect(b.q('viewer-hide')?.querySelector('.label')?.textContent?.trim()).toBe('Make private');
      expect(b.q('viewer-share')).toBeNull();
      const c = await open('/photos/c', { api });
      expect([c.q('viewer-share'), c.q('viewer-hide')]).toEqual([null, null]);
    });

    it('sharing flips the button, updates the timeline beneath, and Undo hides it again', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () => details('b', { visibility: 'private' });
      const v = await open('/photos/b', { api });
      (v.q('viewer-share') as HTMLElement).click();
      await v.settle();
      expect(api.setVisibility).toHaveBeenCalledWith(['b'], 'family', false);
      expect(v.q('viewer-share')).toBeNull();
      expect(v.q('viewer-hide')).not.toBeNull();
      expect(v.timeline.patchVisibility).toHaveBeenCalledWith(['b'], 'family');
      expect(v.snack).toHaveBeenCalledWith('1 item is now visible to the family', 'Undo', {
        duration: 8000,
      });
      v.undo.next();
      await v.settle();
      expect(api.setVisibility).toHaveBeenLastCalledWith(['b'], 'private', true);
      expect(v.timeline.patchVisibility).toHaveBeenLastCalledWith(['b'], 'private');
      expect(v.q('viewer-share')).not.toBeNull();
    });

    it('Undo reverts the asset that was changed, even after paging to another', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () => details('b', { visibility: 'private' });
      const v = await open('/photos/b', { api });
      (v.q('viewer-share') as HTMLElement).click();
      await v.settle();
      await v.key('ArrowRight');
      expect(v.router.url).toBe('/photos/c');
      v.undo.next();
      await v.settle();
      expect(api.setVisibility).toHaveBeenLastCalledWith(['b'], 'private', true);
      expect(v.timeline.patchVisibility).toHaveBeenLastCalledWith(['b'], 'private');
      // c, still shown, is untouched.
      expect(v.q('viewer-hide')).not.toBeNull();
    });

    describe('of a photo in family albums', () => {
      const here = [{ id: 'a', title: 'Album a', assetIds: ['y'] }];
      const other = [{ id: 'z', title: 'Lake', assetIds: ['b'] }];
      const hide = async (url: string, o: Partial<FakeHider>, api = new FakeApi()) => {
        const v = await open(url, { api, hider: Object.assign(new FakeHider(), o) });
        (v.q('viewer-hide') as HTMLElement).click();
        await v.settle();
        return v;
      };

      it('asks first, and stays on it in the timeline; Undo puts it back', async () => {
        const v = await hide('/photos/b', { albums: other });
        expect(v.hider.ask).toHaveBeenCalledExactlyOnceWith(['b']);
        expect(v.api.setVisibility).toHaveBeenCalledExactlyOnceWith(['b'], 'private', true);
        expect(v.router.url).toBe('/photos/b');
        v.undo.next();
        await v.settle();
        expect(v.api.setVisibility).toHaveBeenLastCalledWith(['b'], 'family', false);
        expect(v.hider.putBack).toHaveBeenCalledExactlyOnceWith(other, ['b']);
      });

      it('changes nothing when cancelled', async () => {
        const v = await hide('/photos/b', { albums: null });
        expect(v.api.setVisibility).not.toHaveBeenCalled();
        expect(v.q('viewer-hide')).not.toBeNull();
      });

      it('goes on to the next one in that very album, and Undo brings it back', async () => {
        const api = new FakeApi();
        const before = { ...api.albumNeighborsOf };
        api.setVisibility.mockImplementation(async (ids, visibility) => {
          const gone = { previous: 'x', next: null, canRemove: true, isCover: false };
          if (visibility === 'private') api.albumNeighborsOf = { x: before['x']!, z: gone };
          return { changed: ids };
        });
        const v = await hide('/albums/a/photos/y', { albums: here }, api);
        expect(v.album.patchVisibility).toHaveBeenLastCalledWith(['y'], 'private');
        expect(v.router.url).toBe('/albums/a/photos/z');
        v.hider.putBack.mockImplementationOnce(async () => {
          api.albumNeighborsOf = before;
        });
        v.undo.next();
        await v.settle();
        expect(v.hider.putBack).toHaveBeenCalledExactlyOnceWith(here, ['y']);
        expect(v.album.reload).toHaveBeenCalledTimes(1);
        expect(v.router.url).toBe('/albums/a/photos/y');
        // The neighbours are read again: it is between the two, as before.
        await v.key('ArrowRight');
        expect(v.router.url).toBe('/albums/a/photos/z');
        await v.key('ArrowLeft');
        expect(v.router.url).toBe('/albums/a/photos/y');
      });

      it('closes when it was the only one', async () => {
        const api = new FakeApi();
        api.albumNeighborsOf = {
          y: { previous: null, next: null, canRemove: true, isCover: true },
        };
        const v = await hide('/albums/a/photos/y', { albums: here }, api);
        expect(v.router.url).toBe('/albums/a');
      });

      it('offers no Undo to who could not put it back', async () => {
        const v = await hide('/photos/b', { albums: other, mayAdd: false });
        expect(v.snack).toHaveBeenCalledExactlyOnceWith('1 item is now private', undefined, {
          duration: 8000,
        });
      });

      it('says so when the albums could not be read', async () => {
        const hider = new FakeHider();
        hider.ask.mockRejectedValueOnce({ status: 500 });
        const v = await open('/photos/b', { hider });
        (v.q('viewer-hide') as HTMLElement).click();
        await v.settle();
        expect(v.api.setVisibility).not.toHaveBeenCalled();
        expect(v.snack).toHaveBeenCalledExactlyOnceWith(
          'Could not change who sees them. Try again',
          undefined,
          { duration: 8000 },
        );
      });
    });

    it('says nothing when nothing changed', async () => {
      const api = new FakeApi();
      api.setVisibility.mockResolvedValueOnce({ changed: [] });
      const v = await open('/photos/b', { api });
      (v.q('viewer-hide') as HTMLElement).click();
      await v.settle();
      expect(v.snack).not.toHaveBeenCalled();
    });
  });

  describe('in a personal archive', () => {
    it.each(['private', 'family'] as const)(
      'a %s photo is neither shown nor hidden, in the bar and in More',
      async (visibility) => {
        const api = new FakeApi();
        api.detailsOf['a'] = async () => details('a', { visibility });
        const v = await open('/photos/a', { api, personal: true });
        await v.more();
        expect(v.q('viewer-delete')).not.toBeNull();
        expect(v.q('viewer-make-document')).not.toBeNull();
        expect(v.q('viewer-share')).toBeNull();
        expect(v.q('viewer-hide')).toBeNull();
        expect(document.querySelector('.mat-mdc-menu-panel')?.textContent).not.toMatch(
          /family|private/i,
        );
        // Whether the panel is open is remembered from the viewer before.
        if (!v.q('info-panel')) await v.key('i');
        expect(v.q('info-visibility')).toBeNull();
        expect(v.q('info-uploader')?.textContent).not.toContain('Uploaded by');
      },
    );

    it('a missing photo may only have been deleted', async () => {
      const api = new FakeApi();
      api.detailsOf['gone'] = () => Promise.reject({ status: 404 });
      const v = await open('/photos/gone', { api, personal: true });
      expect(v.q('viewer-missing')?.textContent).toContain('may have been deleted');
      expect(v.q('viewer-missing')?.textContent).not.toContain('private');
    });
  });

  describe('make a document', () => {
    it('is offered for the caller’s own photo only, in the bar and in More, and not inside an album', async () => {
      const api = new FakeApi();
      api.detailsOf['v'] = async () => details('v', { kind: 'video' });
      api.detailsOf['o'] = async () => details('o', { canChangeVisibility: false });
      const own = await open('/photos/b', { api });
      expect(own.q('viewer-make-document')?.getAttribute('aria-label')).toBe('Make a document');
      await own.more();
      const items = [...document.querySelectorAll('.mat-mdc-menu-panel [mat-menu-item]')].map(
        (item) => item.textContent?.trim(),
      );
      expect(items).toContain('Make a document');
      for (const id of ['v', 'o']) {
        const other = await open(`/photos/${id}`, { api });
        expect(other.q('viewer-make-document')).toBeNull();
      }
      const inAlbum = await open('/albums/a/photos/x', { api });
      expect(inAlbum.q('viewer-make-document')).toBeNull();
    });

    it('moves the photo out of the timeline and shows the next one; Undo brings it back', async () => {
      const v = await open('/photos/b');
      (v.q('viewer-make-document') as HTMLElement).click();
      await v.settle();
      expect(v.api.setKind).toHaveBeenCalledWith(['b'], 'document');
      expect(v.timeline.removeLocally).toHaveBeenCalledWith(['b']);
      expect(v.timeline.refreshSummary).toHaveBeenCalled();
      expect(v.actions).toHaveBeenCalledWith('1 photo moved to documents', ['Undo', 'Open'], {
        duration: 8000,
      });
      expect(v.router.url).toBe('/photos/c');
      v.choice.next(0);
      await v.settle();
      expect(v.api.setKind).toHaveBeenLastCalledWith(['b'], 'photo');
      expect(v.timeline.load).toHaveBeenCalled();
      expect(v.router.url).toBe('/photos/b');
    });

    it('Undo after leaving the viewer restores without navigating', async () => {
      const v = await open('/photos/b');
      (v.q('viewer-make-document') as HTMLElement).click();
      await v.settle();
      await v.router.navigateByUrl('/');
      await v.settle();
      v.choice.next(0);
      await v.settle();
      expect(v.api.setKind).toHaveBeenLastCalledWith(['b'], 'photo');
      expect(v.timeline.load).toHaveBeenCalled();
      expect(v.router.url).toBe('/');
    });

    it('Open goes to the document', async () => {
      const v = await open('/photos/b');
      const navigate = vi.spyOn(v.router, 'navigateByUrl').mockResolvedValue(true);
      (v.q('viewer-make-document') as HTMLElement).click();
      await v.settle();
      v.choice.next(1);
      await v.settle();
      expect(navigate).toHaveBeenCalledWith('/documents/b');
    });

    it('stays on the photo and says so when the server refuses', async () => {
      const api = new FakeApi();
      api.setKind.mockRejectedValueOnce({ status: 409 });
      const v = await open('/photos/b', { api });
      (v.q('viewer-make-document') as HTMLElement).click();
      await v.settle();
      expect(v.router.url).toBe('/photos/b');
      expect(v.timeline.removeLocally).not.toHaveBeenCalled();
      expect(v.snack).toHaveBeenCalledWith("Couldn't make it a document", undefined, {
        duration: 8000,
      });
    });
  });

  describe('delete', () => {
    it('Delete moves to the next asset', async () => {
      const v = await open('/photos/b');
      const navigate = vi.spyOn(v.router, 'navigate');
      await v.remove();
      expect(v.api.deleteAssets).toHaveBeenCalledWith(['b']);
      expect(v.router.url).toBe('/photos/c');
      expect(navigate).toHaveBeenLastCalledWith(['/photos', 'c'], {
        replaceUrl: true,
        queryParamsHandling: 'preserve',
      });
      expect(v.snack).toHaveBeenCalledWith('1 item moved to trash', 'Undo', { duration: 8000 });
      // The Delete key does the same.
      await v.key('Delete');
      expect(v.api.deleteAssets).toHaveBeenLastCalledWith(['c']);
      expect(v.router.url).toBe('/photos/b');
    });

    it('deleting the last in order shows the previous', async () => {
      const v = await open('/photos/c');
      await v.remove();
      expect(v.router.url).toBe('/photos/b');
    });

    it('deleting the only asset closes the viewer', async () => {
      const v = await open('/photos/x');
      await v.remove();
      expect(v.api.deleteAssets).toHaveBeenCalledWith(['x']);
      expect(v.router.url).toBe('/');
    });

    it('no Delete button when canDelete is false', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () => details('b', { canDelete: false });
      const v = await open('/photos/b', { api });
      expect(v.q('viewer-info')).not.toBeNull();
      expect(v.q('viewer-delete')).toBeNull();
      await v.key('Delete');
      expect(api.deleteAssets).not.toHaveBeenCalled();
      expect(v.router.url).toBe('/photos/b');
    });

    it('Undo of a delete after leaving the viewer restores without navigating', async () => {
      const v = await open('/photos/b');
      await v.remove();
      await v.router.navigateByUrl('/');
      await v.settle();
      v.undo.next();
      await v.settle();
      expect(v.api.restoreAssets).toHaveBeenCalledWith(['b']);
      expect(v.router.url).toBe('/');
    });

    it('Undo restores and reopens the asset', async () => {
      const v = await open('/photos/b');
      await v.remove();
      expect(v.router.url).toBe('/photos/c');
      v.undo.next();
      await v.settle();
      expect(v.api.restoreAssets).toHaveBeenCalledWith(['b']);
      expect(v.router.url).toBe('/photos/b');
    });
  });

  describe('over the map', () => {
    const URL = '/map/photos/b?place=8.1.1&view=3%2F1%2F1';

    it('pages through the open place under the address of the map, and closes to it', async () => {
      const api = new FakeApi();
      const nowhere = { town: null, region: null, country: null };
      const place = { latitude: 85, longitude: -178, ...nowhere, cell: '9.2.3', byHand: false };
      for (const id of ['a', 'b', 'c']) api.detailsOf[id] = async () => details(id, { place });
      const v = await open(URL, { api, query: { place: '8.1.1' } });
      expect(v.api.neighbors).toHaveBeenCalledWith('b', null, { place: '8.1.1' });
      await v.key('ArrowRight');
      expect(v.router.url).toBe('/map/photos/c?place=8.1.1&view=3%2F1%2F1');
      await v.key('Escape');
      expect(v.router.url).toBe('/map?place=8.1.1&view=3%2F1%2F1');
      expect(v.timeline.reveal).toHaveBeenCalledExactlyOnceWith('c');
    });

    it('a photo moved to the trash leaves the panel, and the next one is shown', async () => {
      const v = await open(URL);
      await v.remove();
      expect(v.timeline.removeLocally).toHaveBeenCalledWith(['b']);
      expect(v.router.url).toBe('/map/photos/c?place=8.1.1&view=3%2F1%2F1');
    });
  });

  describe('in an album', () => {
    it('pages through the album and navigates under /albums/a/photos', async () => {
      const v = await open('/albums/a/photos/x');
      expect(v.api.neighbors).toHaveBeenCalledWith('x', 'a', {});
      const navigate = vi.spyOn(v.router, 'navigate');
      await v.key('ArrowRight');
      expect(v.router.url).toBe('/albums/a/photos/y');
      expect(navigate).toHaveBeenLastCalledWith(['/albums', 'a', 'photos', 'y'], {
        replaceUrl: true,
        queryParamsHandling: 'preserve',
      });
      await v.key('ArrowLeft');
      expect(v.router.url).toBe('/albums/a/photos/x');
    });

    it('keeps the neighbours it fetched ahead', async () => {
      const v = await open('/albums/a/photos/x');
      v.api.neighbors.mockClear();
      await v.key('ArrowRight');
      // y was fetched ahead with x: only z is new.
      expect(v.api.neighbors.mock.calls.map(([id]) => id)).toEqual(['z']);
    });

    it('closing a cold link goes to the album', async () => {
      const v = await open('/albums/a/photos/x');
      await v.key('Escape');
      expect(v.router.url).toBe('/albums/a');
    });

    it('a cold link to a photo not in the album shows the missing state', async () => {
      const v = await open('/albums/a/photos/gone');
      expect(v.q('viewer-missing')).not.toBeNull();
      expect(v.q('viewer-next')).toBeNull();
      expect(v.api.neighbors).not.toHaveBeenCalledWith('gone', null, expect.anything());
    });

    it('Make cover is offered to an editor unless the photo is the cover', async () => {
      let v = await open('/albums/a/photos/x');
      expect(v.q('viewer-cover')).not.toBeNull();
      (v.q('viewer-cover') as HTMLElement).click();
      await v.settle();
      expect(v.api.makeCover).toHaveBeenCalledWith('a', 'x');
      expect(v.album.reloadAlbum).toHaveBeenCalled();
      expect(v.snack).toHaveBeenCalledWith('Cover changed', undefined, { duration: 8000 });
      expect(v.q('viewer-cover')).toBeNull();

      v = await open('/albums/a/photos/y');
      expect(v.q('viewer-cover')).toBeNull();

      v = await open('/albums/a/photos/x', { canEdit: false });
      expect(v.q('viewer-cover')).toBeNull();
    });

    it('Remove from album takes it out, drops it from the album and shows the next', async () => {
      const v = await open('/albums/a/photos/x');
      (v.q('viewer-remove') as HTMLElement).click();
      await v.settle();
      expect(v.api.removeFromAlbum).toHaveBeenCalledWith('a', 'x');
      expect(v.album.drop).toHaveBeenCalledWith(['x']);
      expect(v.snack).toHaveBeenCalledWith('1 photo removed from the album', undefined, {
        duration: 8000,
      });
      expect(v.router.url).toBe('/albums/a/photos/y');
    });

    it('no Remove from album without canRemove', async () => {
      const v = await open('/albums/a/photos/z');
      expect(v.q('viewer-remove')).toBeNull();
    });

    it('deleting in an album drops the photo from the album and pages within it', async () => {
      const v = await open('/albums/a/photos/x');
      await v.remove();
      expect(v.api.deleteAssets).toHaveBeenCalledWith(['x']);
      expect(v.album.drop).toHaveBeenCalledWith(['x']);
      expect(v.timeline.removeLocally).not.toHaveBeenCalled();
      expect(v.router.url).toBe('/albums/a/photos/y');
      v.undo.next();
      await v.settle();
      expect(v.album.reload).toHaveBeenCalled();
      expect(v.router.url).toBe('/albums/a/photos/x');
    });
  });

  describe('add to album', () => {
    it('sends the shown photo, and a photo shown to the family on the way flips', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () => details('b', { visibility: 'private' });
      const add = { run: vi.fn(async () => ({ albumId: 'x', shared: ['b'], complete: true })) };
      const v = await open('/photos/b', { api, add });
      (v.q('viewer-add') as HTMLElement).click();
      await v.settle();
      expect(add.run).toHaveBeenCalledWith([{ id: 'b', ownPrivate: true }]);
      expect(v.q('viewer-hide')).not.toBeNull();
      expect(v.timeline.patchVisibility).toHaveBeenCalledWith(['b'], 'family');
    });

    it("someone else's private photo is not own private", async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () =>
        details('b', { visibility: 'private', canChangeVisibility: false });
      const add = { run: vi.fn(async () => null) };
      const v = await open('/photos/b', { api, add });
      (v.q('viewer-add') as HTMLElement).click();
      await v.settle();
      expect(add.run).toHaveBeenCalledWith([{ id: 'b', ownPrivate: false }]);
    });

    it('no Add to album without album:create', async () => {
      const v = await open('/photos/b', { permissions: ['asset:read'] });
      expect(v.q('viewer-add')).toBeNull();
    });
  });

  describe('favorites', () => {
    /** The viewer with these favorites among a, b and c. */
    async function starred(url: string, stars: string[], o: Parameters<typeof open>[1] = {}) {
      const api = new FakeApi();
      api.stars = stars;
      for (const id of ['a', 'b', 'c', 'y']) {
        api.detailsOf[id] = async () => details(id, { favorite: api.stars.includes(id) });
      }
      const v = await open(url, { api, ...o });
      const name = () => v.q('viewer-favorite')?.getAttribute('aria-label');
      const press = async () => {
        (v.q('viewer-favorite') as HTMLElement).click();
        await v.settle();
      };
      return { ...v, name, press };
    }

    it('the star is in the bar for everyone, and a press changes the mark', async () => {
      const v = await starred('/photos/b', [], { permissions: ['asset:read'] });
      expect(v.name()).toBe('Add to favorites');
      expect(v.q('viewer-favorite')!.closest('.wide')).toBeNull();
      await v.press();
      expect(v.api.setFavorite).toHaveBeenLastCalledWith(['b'], true);
      expect(v.name()).toBe('Remove from favorites');
      await v.press();
      expect(v.api.setFavorite).toHaveBeenLastCalledWith(['b'], false);
      expect(v.name()).toBe('Add to favorites');
      expect(v.snack).not.toHaveBeenCalled();
    });

    it('F does the same on any layout; not in a field, nor held down', async () => {
      const v = await starred('/photos/b', []);
      await v.key('а', { code: 'KeyF' });
      expect(v.name()).toBe('Remove from favorites');
      const field = document.createElement('input');
      document.body.append(field);
      await v.key('f', { code: 'KeyF' }, field);
      field.remove();
      await v.key('f', { code: 'KeyF', repeat: true });
      await v.key('f', { code: 'KeyF', ctrlKey: true });
      expect(v.api.setFavorite).toHaveBeenCalledTimes(1);
    });

    it('under Favorites the photo stays, → goes to the next one, and Undo moves nothing', async () => {
      const v = await starred('/photos/a?favorite=yes', ['a', 'c'], { query: { favorite: true } });
      await v.press();
      expect(v.router.url).toBe('/photos/a?favorite=yes');
      expect(v.snack).toHaveBeenCalledWith('Removed from favorites: 1', 'Undo', { duration: 8000 });
      await v.key('ArrowRight');
      expect(v.router.url).toBe('/photos/c?favorite=yes');
      expect(v.q('viewer-previous')).toBeNull();
      v.undo.next();
      await v.settle();
      expect(v.api.setFavorite).toHaveBeenLastCalledWith(['a'], true);
      expect(v.router.url).toBe('/photos/c?favorite=yes');
      expect(v.q('viewer-previous')).not.toBeNull();
    });

    it('in an album there is no Undo', async () => {
      const v = await starred('/albums/a/photos/y', ['y'], { query: { favorite: true } });
      await v.press();
      expect(v.api.setFavorite).toHaveBeenLastCalledWith(['y'], false);
      expect(v.snack).not.toHaveBeenCalled();
    });

    it('no star before the details are in', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = () => new Promise(() => undefined);
      const v = await open('/photos/b', { api });
      expect(v.q('viewer-favorite')).toBeNull();
      await v.key('f', { code: 'KeyF' });
      expect(api.setFavorite).not.toHaveBeenCalled();
    });
  });

  describe('over a filtered timeline', () => {
    /** The viewer over the caller's private photos a, b and c. */
    async function openPrivate(id: string, own = ['a', 'b', 'c']) {
      const api = new FakeApi();
      api.own = own;
      for (const one of ['a', 'b', 'c']) {
        api.detailsOf[one] = async () =>
          details(one, { visibility: api.own.includes(one) ? 'private' : 'family' });
      }
      api.setVisibility.mockImplementation(async (ids, visibility) => {
        const rest = api.own.filter((one) => !ids.includes(one));
        api.own = visibility === 'private' ? [...rest, ...ids].sort() : rest;
        return { changed: ids };
      });
      const v = await open(`/photos/${id}?show=private`, { api, query: { visibility: 'private' } });
      const share = async () => {
        (v.q('viewer-share') as HTMLElement).click();
        await v.settle();
      };
      return { ...v, share };
    }

    it('paging, Delete, Undo and closing a cold link keep the filter in the address', async () => {
      const v = await openPrivate('a');
      await v.key('ArrowRight');
      expect(v.router.url).toBe('/photos/b?show=private');
      await v.remove();
      expect(v.router.url).toBe('/photos/c?show=private');
      v.undo.next();
      await v.settle();
      expect(v.router.url).toBe('/photos/b?show=private');
      await v.key('Escape');
      expect(v.router.url).toBe('/?show=private');
    });

    it('a photo shown to the family stays on the screen, and → goes to the next match', async () => {
      const v = await openPrivate('a');
      await v.share();
      expect(v.router.url).toBe('/photos/a?show=private');
      expect(v.q('viewer-hide')).not.toBeNull();
      await v.key('ArrowRight');
      expect(v.router.url).toBe('/photos/b?show=private');
      expect(v.q('viewer-previous')).toBeNull();
    });

    it('closing on a photo that left the filter reveals the next one', async () => {
      const v = await openPrivate('a');
      await v.share();
      await v.key('Escape');
      expect(v.timeline.reveal).toHaveBeenCalledExactlyOnceWith('b');
    });

    it('after the last private photo there are no arrows, and closing works', async () => {
      const v = await openPrivate('b', ['b']);
      await v.share();
      expect(v.q('viewer-previous')).toBeNull();
      expect(v.q('viewer-next')).toBeNull();
      await v.key('Escape');
      expect(v.router.url).toBe('/?show=private');
    });

    it('a photo that never matched opens from a link and pages into the matching ones', async () => {
      const v = await openPrivate('b', ['a', 'c']);
      expect(v.q('viewer-missing')).toBeNull();
      await v.key('ArrowRight');
      expect(v.router.url).toBe('/photos/c?show=private');
    });
  });

  describe('the description and the tags', () => {
    type Opened = Awaited<ReturnType<typeof open>>;

    /** The viewer with Information open. */
    async function informed(url: string, o: Parameters<typeof open>[1] = {}) {
      sessionStorage.setItem(PANEL_KEY, 'open');
      const api = o.api ?? new FakeApi();
      for (const id of ['a', 'b', 'c', 'x', 'y', 'z']) {
        api.detailsOf[id] ??= async () => details(id, { tags: api.tagged.tags[id] ?? [] });
      }
      return open(url, { ...o, api });
    }
    const click = async (v: Opened, name: string) => {
      (v.q(name) as HTMLElement).click();
      await v.settle();
    };
    const type = async (v: Opened, text: string) => {
      if (!v.q('description-field')) {
        await click(v, v.q('description-add') ? 'description-add' : 'description-edit');
      }
      const field = v.q('description-field') as HTMLTextAreaElement;
      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await v.settle();
    };
    const typed = (v: Opened) => (v.q('description-field') as HTMLTextAreaElement | null)?.value;

    afterEach(() => sessionStorage.clear());

    it('saves the description and shows it; a failure keeps the field and its text', async () => {
      const v = await informed('/photos/b');
      await type(v, ' Лодка ');
      v.api.describe.mockRejectedValueOnce({ status: 0 });
      await click(v, 'description-save');
      expect(v.snack).toHaveBeenCalledWith("Couldn't save the description. Try again", undefined, {
        duration: 8000,
      });
      expect(typed(v)).toBe(' Лодка ');
      await click(v, 'description-save');
      expect(v.api.describe).toHaveBeenLastCalledWith('b', 'Лодка');
      expect(v.q('description-field')).toBeNull();
      expect(v.q('description-text')!.textContent).toBe('Лодка');
      // Saved: there is nothing to ask about.
      await v.key('ArrowRight');
      expect(v.router.url).toBe('/photos/c');
      expect(v.asked).not.toHaveBeenCalled();
    });

    it('who may not describe it sees neither, when there is none', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () => details('b', { canDescribe: false });
      const v = await informed('/photos/b', { api });
      expect(v.q('info-panel')).not.toBeNull();
      expect([v.q('photo-description'), v.q('photo-tags')]).toEqual([null, null]);
    });

    it('the place is changed by whoever may describe the photo, who stays where they are', async () => {
      const api = new FakeApi();
      const names = { town: { en: 'Como', ru: 'Комо' }, region: null, country: null };
      const spot = { latitude: 45.81, longitude: 9.08 };
      api.detailsOf['b'] = async () =>
        details('b', {
          place: api.located.places['b']
            ? { ...spot, ...names, cell: '24.9.7', byHand: true }
            : null,
        });
      const placing = vi.fn(async (ids: string[], _now: unknown) => {
        void _now;
        await TestBed.inject(PlaceEdits).change(ids, spot, false);
        return ids;
      });
      const query = { place: 'none' };
      const v = await informed('/photos/b?place=none', { api, placing, query });
      expect(v.q('info-place')!.textContent).toContain('Set place');
      await click(v, 'info-set-place');
      await v.settle();
      expect(placing).toHaveBeenCalledExactlyOnceWith(['b'], null, expect.any(Function));
      expect(v.router.url).toBe('/photos/b?place=none');
      expect(v.q('info-place')!.textContent).toMatch(/Como[^]*Given by hand[^]*Change/);
      await click(v, 'info-set-place');
      expect(placing.mock.lastCall![1]).toMatchObject({ ...spot, ...names });
      // It has left the timeline beneath.
      await v.key('Escape');
      expect(v.timeline.reveal).toHaveBeenCalledExactlyOnceWith('c');
    });

    it('the place is asked about only while its photo is on the screen', async () => {
      const placing = vi.fn(async (_ids: string[], _now: unknown, _still: () => boolean) => {
        void [_ids, _now, _still];
        return [];
      });
      const v = await informed('/photos/b', { placing });
      await click(v, 'info-set-place');
      const paged = placing.mock.lastCall![2];
      expect(paged()).toBe(true);
      await v.key('ArrowRight');
      await v.settle();
      expect(v.router.url).toBe('/photos/c');
      expect(paged()).toBe(false);
      await click(v, 'info-set-place');
      const closed = placing.mock.lastCall![2];
      expect(closed()).toBe(true);
      await v.key('Escape');
      await v.settle();
      expect(v.router.url).toBe('/');
      expect(closed()).toBe(false);
    });

    it('nobody else is offered to change the place', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () => details('b', { canDescribe: false });
      const v = await informed('/photos/b', { api });
      expect(v.q('info-place')).toBeNull();
    });

    it('keys in the dialog of the place are its own', async () => {
      const v = await informed('/photos/b');
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      const map = dialog.appendChild(document.createElement('canvas'));
      document.body.append(dialog);
      for (const k of ['ArrowRight', '+', 'Delete', 'Escape']) await v.key(k, {}, map);
      dialog.remove();
      expect(v.router.url).toBe('/photos/b');
      expect(v.api.deleteAssets).not.toHaveBeenCalled();
    });

    it('a video has both too', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () => details('b', { kind: 'video', tags: ['Дача'] });
      const v = await informed('/photos/b', { api });
      expect(v.q('description-add')).not.toBeNull();
      expect(v.q('photo-tag')).not.toBeNull();
    });

    it('arrows, F and Delete in the fields do not reach the viewer; Escape leaves the field, not the viewer', async () => {
      const v = await informed('/photos/b');
      await click(v, 'description-add');
      const press = async (on: string) => {
        for (const k of ['ArrowRight', 'Delete', 'i']) await v.key(k, {}, v.q(on)!);
        await v.key('f', { code: 'KeyF' }, v.q(on)!);
      };
      await press('description-field');
      await v.key('Escape', {}, v.q('description-field')!);
      expect(v.q('description-field')).toBeNull();
      expect(v.asked).not.toHaveBeenCalled();
      await click(v, 'photo-tag-add');
      await press('tag-field');
      await v.key('Escape', {}, v.q('tag-field')!);
      expect(v.q('tag-field')).toBeNull();
      expect(v.router.url).toBe('/photos/b');
      expect(v.api.deleteAssets).not.toHaveBeenCalled();
      expect(v.api.setFavorite).not.toHaveBeenCalled();
    });

    const WAYS: Record<string, (v: Opened) => unknown> = {
      'next photo': (v) => v.key('ArrowRight'),
      close: (v) => click(v, 'viewer-close'),
      'browser Back': (v) => {
        v.router.setUpLocationChangeListener();
        TestBed.inject(Location).back();
      },
      Delete: (v) => v.key('Delete'),
      'a tag': (v) => click(v, 'photo-tag'),
    };
    it.each(Object.keys(WAYS))(
      'with changed text %s asks first; Stay keeps photo and text',
      async (way) => {
        const api = new FakeApi();
        api.tagged.tags['b'] = ['Дача'];
        const v = await informed('/photos/b', { api });
        await type(v, 'Лодка');
        await WAYS[way]!(v);
        await v.settle();
        expect(v.asked).toHaveBeenCalledExactlyOnceWith(LeaveDescriptionDialog);
        expect(v.router.url).toBe('/photos/b');
        expect(typed(v)).toBe('Лодка');
        expect(v.api.deleteAssets).not.toHaveBeenCalled();
      },
    );

    it('Show on map leaves the search and the filter behind, and what is typed only if allowed', async () => {
      const placed = (id: string) =>
        details(id, {
          place: {
            ...{ latitude: 46.01034, longitude: 9.2837, cell: '24.9.7', byHand: false },
            ...{ town: { en: 'Varenna', ru: 'Варенна' }, region: null, country: null },
          },
        });
      for (const leave of [false, true]) {
        const api = new FakeApi();
        api.detailsOf['b'] = async () => placed('b');
        const v = await informed('/photos/b?q=дача&kind=photo', { api, leave });
        expect(v.q('info-place')!.textContent).toContain('Varenna');
        await type(v, 'Лодка');
        await click(v, 'info-on-map');
        await v.settle();
        expect(v.asked).toHaveBeenCalledOnce();
        const { pathname, searchParams } = new URL(v.router.url, 'http://x');
        expect(pathname).toBe(leave ? '/map' : '/photos/b');
        if (leave) {
          expect(Object.fromEntries(searchParams)).toEqual({
            near: '24.9.7',
            view: '14/46.0103/9.2837',
          });
        }
      }
    });

    it.each(Object.keys(WAYS))('on Leave %s goes on, asked once', async (way) => {
      const api = new FakeApi();
      api.tagged.tags['b'] = ['Дача'];
      const v = await informed('/photos/b', { api, leave: true });
      await type(v, 'Лодка');
      await WAYS[way]!(v);
      await v.settle();
      expect(v.asked).toHaveBeenCalledOnce();
      expect(v.router.url).not.toBe('/photos/b');
      expect(typed(v)).toBeUndefined();
    });

    it('Remove from album and Make a document ask first too', async () => {
      const v = await informed('/albums/a/photos/x');
      await type(v, 'Лодка');
      await click(v, 'viewer-remove');
      expect(v.asked).toHaveBeenCalledOnce();
      expect(v.api.removeFromAlbum).not.toHaveBeenCalled();
      const w = await informed('/photos/b');
      await type(w, 'Лодка');
      await click(w, 'viewer-make-document');
      expect(w.asked).toHaveBeenCalledOnce();
      expect(w.api.setKind).not.toHaveBeenCalled();
    });

    it('Escape on changed text asks the same; the family switch and the tab ask as well', async () => {
      const v = await informed('/photos/b');
      await type(v, 'Лодка');
      await v.key('Escape', {}, v.q('description-field')!);
      expect(v.asked).toHaveBeenCalledOnce();
      expect(typed(v)).toBe('Лодка');
      expect(await TestBed.inject(UnsavedChanges).mayLeave()).toBe(false);
      const closing = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(closing);
      expect(closing.defaultPrevented).toBe(true);
      await click(v, 'description-cancel');
      const quiet = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(quiet);
      expect(quiet.defaultPrevented).toBe(false);
    });

    it('going on while the text is being saved waits for the answer and asks nothing', async () => {
      const v = await informed('/photos/b');
      await type(v, 'Лодка');
      let save!: () => void;
      v.api.describe.mockImplementationOnce(
        (id, description) =>
          new Promise((resolve) => (save = () => resolve(details(id, { description })))),
      );
      await click(v, 'description-save');
      // The page is not stable until the answer: it is waited for.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(v.router.url).toBe('/photos/b');
      save();
      await v.settle();
      expect(v.router.url).toBe('/photos/c');
      expect(v.asked).not.toHaveBeenCalled();
    });

    it('closing Information keeps the text for when it opens again', async () => {
      const v = await informed('/photos/b');
      await type(v, 'Лодка');
      await click(v, 'viewer-info');
      expect(v.q('info-panel')).toBeNull();
      await click(v, 'viewer-info');
      expect(typed(v)).toBe('Лодка');
    });

    it('unchanged text asks nothing', async () => {
      const api = new FakeApi();
      api.detailsOf['b'] = async () => details('b', { description: 'Лодка' });
      const v = await informed('/photos/b', { api });
      await type(v, ' Лодка\n');
      await v.key('ArrowRight');
      expect(v.asked).not.toHaveBeenCalled();
      expect(v.router.url).toBe('/photos/c');
      expect(v.q('description-field')).toBeNull();
    });

    it('keys pressed in a dialog or a menu over the viewer are not the viewer’s', async () => {
      const v = await informed('/photos/b');
      const over = document.createElement('div');
      over.setAttribute('role', 'dialog');
      const button = over.appendChild(document.createElement('button'));
      document.body.append(over);
      for (const k of ['Escape', 'ArrowRight', 'Delete']) await v.key(k, {}, button);
      over.remove();
      expect(v.router.url).toBe('/photos/b');
      expect(v.api.deleteAssets).not.toHaveBeenCalled();
    });

    it('the field suggests the tags in use, read when it opens, and adds', async () => {
      const v = await informed('/photos/b');
      v.api.tagged.names = ['Дача', 'Лето'];
      await click(v, 'photo-tag-add');
      const field = v.q('tag-field') as HTMLInputElement;
      field.value = 'дач';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await v.settle();
      const options = [...document.querySelectorAll<HTMLElement>('[data-test="tag-option"]')];
      expect(options.map((option) => option.textContent.trim())).toEqual(['Дача']);
      options[0]!.click();
      await v.settle();
      expect(v.api.tagged.sent).toEqual([{ ids: ['b'], add: ['Дача'], remove: [] }]);
      expect(v.q('photo-tag')!.textContent.trim()).toBe('Дача');
      expect(v.snack).not.toHaveBeenCalled();
    });

    it('Delete on a tag does not delete the photo', async () => {
      const api = new FakeApi();
      api.tagged.tags = { b: ['Дача', 'Лето'] };
      const v = await informed('/photos/b', { api });
      await click(v, 'photo-tag-remove');
      // The cross of the next tag has the focus now.
      for (const on of ['photo-tag-remove', 'photo-tag', 'photo-tag-add']) {
        await v.key('Delete', {}, v.q(on)!);
      }
      expect(v.api.deleteAssets).not.toHaveBeenCalled();
      expect(v.router.url).toBe('/photos/b');
    });

    describe('a tag that could not be added', () => {
      const type = async (v: Opened, text: string) => {
        const field = v.q('tag-field') as HTMLInputElement;
        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        await v.settle();
        return field;
      };
      const offline = async () => {
        const v = await informed('/photos/b');
        await click(v, 'photo-tag-add');
        v.api.tagged.before = () => {
          throw { status: 0 };
        };
        return v;
      };

      it('is back in the field, and Enter tries again', async () => {
        const v = await offline();
        const field = await type(v, 'Дача у реки');
        await v.key('Enter', {}, field);
        expect(v.snack).toHaveBeenCalledOnce();
        expect(field.value).toBe('Дача у реки');
        v.api.tagged.before = () => undefined;
        await v.key('Enter', {}, field);
        expect(v.api.tagged.tags['b']).toEqual(['Дача у реки']);
        expect(field.value).toBe('');
      });

      it('stands before what was typed meanwhile, and several are entered one by one', async () => {
        const v = await offline();
        const field = await type(v, 'Река, Лес, по');
        expect(field.value.split(', ').toSorted()).toEqual(['Лес', 'Река', 'по'].toSorted());
        expect(field.value).toMatch(/, по$/);
        v.api.tagged.before = () => undefined;
        await v.key('Enter', {}, field);
        expect(v.api.tagged.tags['b']!.toSorted()).toEqual(['Лес', 'Река', 'по'].toSorted());
      });

      it('does not go to another photo', async () => {
        const v = await offline();
        let refuse!: (reason: unknown) => void;
        v.api.tagged.before = () => new Promise((_, reject) => (refuse = reject));
        await v.key('Enter', {}, await type(v, 'Дача'));
        await click(v, 'viewer-next');
        if (!v.q('tag-field')) await click(v, 'photo-tag-add');
        refuse({ status: 0 });
        await v.settle();
        expect((v.q('tag-field') as HTMLInputElement).value).toBe('');
      });
    });

    it('under a tag, removing it keeps the photo on the screen and offers Undo; Next goes on', async () => {
      const api = new FakeApi();
      api.tagged.tags = { b: ['Дача', 'Лето'], c: ['Дача'] };
      const v = await informed('/photos/b?tag=дача', { api, query: { tag: ['Дача'] } });
      const cross = (name: string) =>
        document.querySelector<HTMLElement>(`[aria-label="Remove the tag ${name}"]`)!;
      cross('Лето').click();
      await v.settle();
      expect(v.snack).not.toHaveBeenCalled();
      cross('Дача').click();
      await v.settle();
      expect(v.snack).toHaveBeenCalledExactlyOnceWith('Tags changed on 1 photo', 'Undo', {
        duration: 8000,
      });
      expect(new URL(v.router.url, 'http://x').pathname).toBe('/photos/b');
      expect(v.q('photo-tag')).toBeNull();
      await v.key('ArrowRight');
      expect(new URL(v.router.url, 'http://x').pathname).toBe('/photos/c');
      v.undo.next();
      await v.settle();
      expect(api.tagged.tags['b']).toEqual(['Дача']);
      expect(new URL(v.router.url, 'http://x').pathname).toBe('/photos/c');
    });

    it('another photo opened before the answer: the message and Undo are about the first one', async () => {
      const api = new FakeApi();
      api.tagged.tags = { b: ['Дача'], c: ['Дача'] };
      const v = await informed('/photos/b?tag=дача', { api, query: { tag: ['Дача'] } });
      let release!: () => void;
      api.tagged.before = () => new Promise((resolve) => (release = resolve));
      await click(v, 'photo-tag-remove');
      await v.key('ArrowRight');
      expect(v.snack).not.toHaveBeenCalled();
      api.tagged.before = () => undefined;
      release();
      await v.settle();
      expect(v.snack).toHaveBeenCalledOnce();
      expect(v.q('photo-tag')!.textContent.trim()).toBe('Дача');
      v.undo.next();
      await v.settle();
      expect(api.tagged.tags).toEqual({ b: ['Дача'], c: ['Дача'] });
    });

    it('every route of the viewer asks before it is left', () => {
      const viewers = GALLERY_ROUTES.flatMap((route) => route.children ?? []).filter(
        ({ path }) => path === 'photos/:id',
      );
      expect(viewers.map((route) => route.canDeactivate)).toEqual([
        [keepUnsaved],
        [keepUnsaved],
        [keepUnsaved],
      ]);
    });
  });
});
