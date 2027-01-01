import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GuestItem, GuestView } from '../data-access';
import { LINK, aGuestAlbum, aGuestItem, setup } from './testing';

const TAKEN = { local: '2026-07-03T10:05:00.000', offset: null };

const view = (
  id: string,
  previous: string | null,
  next: string | null,
  change: Partial<GuestItem> = {},
): GuestView => ({ item: aGuestItem(id, change), previous, next });

/** x, y and z, as the album has them. */
const X = view('x', null, 'y', { takenAt: TAKEN });
const Y = view('y', 'x', 'z', { takenAt: TAKEN });
const Z = view('z', 'y', null, { takenAt: TAKEN });

/** At `address`; `answered`: it is the album's, and the album has come. */
async function open(lang: 'en' | 'ru' = 'en', address = '/s/abc', answered = true) {
  const r = await setup(lang, address);
  // The app's router listens to the browser's history from its first navigation on.
  const router = TestBed.inject(Router);
  router.setUpLocationChangeListener();
  if (answered) await r.open([X.item, Y.item, Z.item]);
  const answerItem = ({ item, ...rest }: GuestView) =>
    r.answer(`${LINK}/items/${item.id}`, { item, ...rest });
  const tile = (id: string) => r.host.querySelector<HTMLElement>(`a[data-id="${id}"]`);
  const openTile = async (shown: GuestView) => {
    tile(shown.item.id)!.click();
    await r.settle();
    await answerItem(shown);
  };
  const key = async (name: string, on: EventTarget = document) => {
    on.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
    await r.settle();
  };
  const src = (test: string) => r.q(test)?.getAttribute('src');
  return { ...r, router, answerItem, tile, openTile, key, src };
}

describe('GuestViewerPage', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
    document.documentElement.style.overflow = '';
  });

  it('pages by arrows, keys and swipes, and stops at the ends', async () => {
    const r = await open();
    await r.openTile(X);
    expect(r.router.url).toBe('/s/abc/photos/x');
    expect(r.src('viewer-photo')).toBe(`${LINK}/items/x/preview`);
    expect(r.q('guest-date')!.textContent!.replace(/\s+/g, ' ').trim()).toBe(
      'Friday, July 3, 2026 at 10:05 AM',
    );
    // The first one: there is nothing before it.
    expect(r.q('guest-previous')).toBeNull();
    await r.key('ArrowLeft');
    expect(r.router.url).toBe('/s/abc/photos/x');

    await r.click('guest-next');
    await r.answerItem(Y);
    expect(r.router.url).toBe('/s/abc/photos/y');
    expect(r.src('viewer-photo')).toBe(`${LINK}/items/y/preview`);
    await r.click('guest-previous');
    await r.answerItem(X);
    await r.key('ArrowRight');
    await r.answerItem(Y);

    const swipe = async (from: number, to: number) => {
      const stage = r.q('guest-stage')!;
      const send = (type: string, clientX: number) =>
        stage.dispatchEvent(new MouseEvent(type, { clientX, clientY: 300, bubbles: true }));
      send('pointerdown', from);
      send('pointerup', to);
      await r.settle();
    };
    await swipe(600, 600 - window.innerWidth / 4 - 10);
    await r.answerItem(Z);
    expect(r.router.url).toBe('/s/abc/photos/z');
    // The last one.
    expect(r.q('guest-next')).toBeNull();
    await r.key('ArrowRight');
    await swipe(600, 600 - window.innerWidth / 4 - 10);
    expect(r.router.url).toBe('/s/abc/photos/z');
    await swipe(100, 110 + window.innerWidth / 4);
    await r.answerItem(Y);
    await r.key('ArrowLeft');
    await r.answerItem(X);
    expect(r.router.url).toBe('/s/abc/photos/x');
    r.http.verify();
  });

  it('keeps the photo until the next one comes, and a step asked for meanwhile', async () => {
    const r = await open();
    await r.openTile(X);
    await r.key('ArrowRight');
    await r.key('ArrowRight');
    expect(r.src('viewer-photo')).toBe(`${LINK}/items/x/preview`);
    expect(r.q('guest-download')!.getAttribute('href')).toBe(`${LINK}/items/x/file`);
    await r.answerItem(Y);
    await r.answerItem(Z);
    expect(r.router.url).toBe('/s/abc/photos/z');
    expect(r.src('viewer-photo')).toBe(`${LINK}/items/z/preview`);
  });

  it('hears no keys while a dialog is open over it', async () => {
    const r = await open();
    await r.openTile(view('y', 'x', 'z'));
    // Asked for before the viewer was opened, answered after: the dialog comes over it.
    await r.click('download-album');
    await r.answer(`${LINK}/zip`, { id: 'z1', status: 'queued', done: 0, total: 3, size: null });
    const dialog = () => document.querySelector('mat-dialog-container');
    await r.key('ArrowRight', dialog()!);
    await r.key('ArrowLeft', dialog()!);
    expect(r.router.url).toBe('/s/abc/photos/y');
    dialog()!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }),
    );
    await r.settle();
    expect(dialog()).toBeNull();
    expect(r.router.url).toBe('/s/abc/photos/y');
    expect(r.q('guest-viewer')).not.toBeNull();
    // With the dialog gone the keys are the viewer's again.
    await r.key('Escape');
    await vi.waitFor(() => expect(r.router.url).toBe('/s/abc'));
    r.http.verify();
  });

  it('leaves the arrows to a video that has the focus', async () => {
    const r = await open();
    const video = { kind: 'video', video: { status: 'ready' } } as const;
    await r.openTile(view('x', null, 'y', video));
    expect(r.src('viewer-video')).toBe(`${LINK}/items/x/video`);
    expect(r.q('viewer-video')!.getAttribute('poster')).toBe(`${LINK}/items/x/preview`);
    await r.key('ArrowRight', r.q('viewer-video')!);
    expect(r.router.url).toBe('/s/abc/photos/x');
    await r.key('Escape', r.q('viewer-video')!);
    await vi.waitFor(() => expect(r.router.url).toBe('/s/abc'));
  });

  it('closes back to the album, whatever was paged through, and puts the focus on the tile', async () => {
    const r = await open();
    await r.harness.navigateByUrl('/elsewhere');
    await r.harness.navigateByUrl('/s/abc');
    await r.settle();
    await r.open([X.item, Y.item, Z.item]);
    await r.openTile(X);
    expect(document.activeElement).toBe(r.q('guest-viewer'));
    // The album beneath stays as it is, and does not scroll.
    expect(r.tile('x')).not.toBeNull();
    expect(document.documentElement.style.overflow).toBe('hidden');
    await r.key('ArrowRight');
    await r.answerItem(Y);
    await r.key('Escape');
    await vi.waitFor(() => expect(r.q('guest-viewer')).toBeNull());
    await r.settle();
    expect(r.router.url).toBe('/s/abc');
    expect(document.activeElement).toBe(r.tile('y'));
    expect(document.documentElement.style.overflow).toBe('');

    // Back in history: the next step leaves the album, and there is no photo on the way.
    TestBed.inject(Location).back();
    await vi.waitFor(() => expect(r.router.url).toBe('/elsewhere'));
  });

  it('shows nothing of the photo that was open before', async () => {
    const r = await open();
    await r.openTile(X);
    await r.key('Escape');
    await vi.waitFor(() => expect(r.q('guest-viewer')).toBeNull());
    r.tile('z')!.click();
    await r.settle();
    expect(r.router.url).toBe('/s/abc/photos/z');
    expect(r.q('guest-viewer')).not.toBeNull();
    for (const hook of ['viewer-photo', 'guest-date', 'guest-download', 'guest-next']) {
      expect(r.q(hook), hook).toBeNull();
    }
    await r.answerItem(Z);
    expect(r.src('viewer-photo')).toBe(`${LINK}/items/z/preview`);
  });

  it('closes once, however many times it is asked to', async () => {
    const r = await open('en', '/elsewhere', false);
    await r.harness.navigateByUrl('/s/abc');
    await r.settle();
    await r.open([X.item, Y.item, Z.item]);
    await r.openTile(X);
    const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    escape();
    escape();
    r.q('guest-close')!.click();
    await vi.waitFor(() => expect(r.q('guest-viewer')).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    await r.settle();
    expect(r.router.url).toBe('/s/abc');
    // The next one closes as well.
    await r.openTile(Y);
    await r.key('Escape');
    await vi.waitFor(() => expect(r.router.url).toBe('/s/abc'));
  });

  it('keeps the focus when the control that had it goes away', async () => {
    const r = await open();
    await r.openTile(X);
    const next = r.q('guest-next')!;
    next.focus();
    next.click();
    await r.settle();
    await r.answerItem(Y);
    // Still there, and left alone.
    expect(document.activeElement).toBe(r.q('guest-next'));
    await r.click('guest-next');
    await r.answerItem(Z);
    expect(r.q('guest-next')).toBeNull();
    expect(document.activeElement).toBe(r.q('guest-viewer'));

    r.q('guest-previous')!.focus();
    await r.click('guest-previous');
    await r.refuse(`${LINK}/items/y`, 0);
    expect(r.q('guest-error')).not.toBeNull();
    expect(document.activeElement).toBe(r.q('guest-viewer'));
    r.q('guest-retry')!.focus();
    await r.click('guest-retry');
    expect(document.activeElement).toBe(r.q('guest-viewer'));
    await r.answerItem(Y);
    r.q('guest-download')!.focus();
    await r.key('ArrowLeft');
    await r.refuse(`${LINK}/items/x`, 404);
    await r.answer(LINK, aGuestAlbum());
    expect(r.q('guest-gone')).not.toBeNull();
    expect(document.activeElement).toBe(r.q('guest-viewer'));
  });

  it('opens from its address alone', async () => {
    const r = await open('en', '/s/abc/photos/y');
    await r.answerItem(Y);
    expect(r.src('viewer-photo')).toBe(`${LINK}/items/y/preview`);
    expect(r.q('guest-previous')).not.toBeNull();
    await r.click('guest-next');
    await r.answerItem(Z);
    await r.click('guest-close');
    expect(r.router.url).toBe('/s/abc');
    expect(r.q('guest-viewer')).toBeNull();
    expect(r.q('cover')).not.toBeNull();
    expect(document.activeElement).toBe(r.tile('z'));
  });

  it('has tooltips that take no clicks from what they lie over', async () => {
    const r = await open();
    await r.openTile(Y);
    for (const hook of ['guest-close', 'guest-previous', 'guest-next']) {
      r.q(hook)!.dispatchEvent(new MouseEvent('mouseenter'));
      const panel = await vi.waitFor(() => {
        const found = document.querySelector('.sk-viewer-tooltip')?.closest('.cdk-overlay-pane');
        expect(found?.textContent).toBe(r.q(hook)!.getAttribute('aria-label'));
        return found!;
      });
      expect(panel.classList).toContain('mat-mdc-tooltip-panel-non-interactive');
      r.q(hook)!.dispatchEvent(new MouseEvent('mouseleave'));
      await vi.waitFor(() => expect(document.querySelector('.sk-viewer-tooltip')).toBeNull());
    }
  });

  it('downloads the file of the link', async () => {
    const r = await open();
    await r.openTile(view('x', null, null, { pictureVersion: 3 }));
    expect(r.src('viewer-photo')).toBe(`${LINK}/items/x/preview?v=3`);
    const link = r.q('guest-download')!;
    expect(link.getAttribute('href')).toBe('/api/v1/links/abc/items/x/file');
    expect(link.hasAttribute('download')).toBe(true);
    expect(link.getAttribute('aria-label')).toBe('Download');
  });

  it('shows no date when there is none', async () => {
    const r = await open('ru');
    await r.openTile(view('x', null, 'y'));
    expect(r.q('guest-date')).toBeNull();
    expect(r.q('guest-viewer')!.getAttribute('aria-label')).toBe('Фото');
    expect(r.q('viewer-photo')!.getAttribute('alt')).toBe('Фото');
    await r.key('ArrowRight');
    await r.answerItem(Y);
    expect(r.q('guest-date')!.textContent).toContain('3 июля 2026');
    expect(r.q('viewer-photo')!.getAttribute('alt')).toMatch(/^Фото, .*3 июля 2026/);
  });

  it('says when a video is still processing or cannot be played', async () => {
    const r = await open();
    const video = (status: 'processing' | 'failed') =>
      ({ kind: 'video', video: { status } }) as const;
    await r.openTile(view('x', null, 'y', video('processing')));
    expect(r.q('viewer-video-processing')!.textContent).toContain('Video is processing');
    expect(r.q('guest-download')!.getAttribute('href')).toBe(`${LINK}/items/x/file`);
    await r.key('ArrowRight');
    await r.answerItem(view('y', 'x', null, video('failed')));
    expect(r.q('viewer-video-failed')!.textContent).toContain("can't be played here");
    expect(r.q('guest-download')!.getAttribute('href')).toBe(`${LINK}/items/y/file`);
  });

  it('says when a photo is gone, and reads the album again', async () => {
    const r = await open();
    await r.openTile(X);
    await r.key('ArrowRight');
    await r.refuse(`${LINK}/items/y`, 404);
    await r.answer(LINK, aGuestAlbum({ count: 2 }));
    // Said at once: the tiles beneath are read meanwhile.
    expect(r.tile('y')).not.toBeNull();
    expect(r.q('guest-gone')!.textContent).toContain('This photo is no longer here');
    for (const hook of ['viewer-photo', 'guest-download', 'guest-date', 'guest-next']) {
      expect(r.q(hook), hook).toBeNull();
    }
    await r.answer(`${LINK}/items`, { items: [X.item, Z.item], nextCursor: null });
    expect(r.tile('y')).toBeNull();
    expect(r.q('count')!.textContent).toBe('2 photos and videos');
    await r.click('guest-to-album');
    await vi.waitFor(() => expect(r.q('guest-viewer')).toBeNull());
    expect(r.router.url).toBe('/s/abc');
  });

  it('says when the whole album is gone', async () => {
    const r = await open();
    await r.openTile(X);
    await r.key('ArrowRight');
    await r.refuse(`${LINK}/items/y`, 404);
    await r.refuse(LINK, 404);
    expect(r.q('not-available')!.textContent).toContain('This album is not available');
    expect(r.q('guest-viewer')).toBeNull();
    expect(r.pictures()).toEqual([]);
    expect(document.documentElement.style.overflow).toBe('');
  });

  it('offers to try again when the network fails', async () => {
    const r = await open();
    r.tile('x')!.click();
    await r.settle();
    await r.refuse(`${LINK}/items/x`, 0);
    expect(r.q('guest-error')!.textContent).toContain("Couldn't load this photo");
    await r.click('guest-retry');
    expect(r.q('guest-error')).toBeNull();
    // Gone or not: the album could not be asked.
    await r.refuse(`${LINK}/items/x`, 404);
    await r.refuse(LINK, 0);
    expect(r.q('guest-error')).not.toBeNull();
    expect(r.tile('x')).not.toBeNull();
    await r.click('guest-retry');
    await r.answerItem(X);
    expect(r.src('viewer-photo')).toBe(`${LINK}/items/x/preview`);
  });

  it('shows nothing of one link under another', async () => {
    const r = await open();
    await r.openTile(X);
    await r.harness.navigateByUrl('/s/xyz/photos/q');
    await r.settle();
    expect(r.q('guest-viewer')).not.toBeNull();
    expect(r.pictures()).toEqual([]);
    expect(r.q('guest-download')).toBeNull();
    await r.answer('/api/v1/links/xyz/items/q', view('q', null, null));
    expect(r.src('viewer-photo')).toBe('/api/v1/links/xyz/items/q/preview');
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
          unobserve(): void {}
          disconnect(): void {}
        },
      );
    });
    afterEach(() => vi.unstubAllGlobals());

    const LARGE = { width: 3000, height: 2000, takenAt: TAKEN };

    /** On a stage of 1000 by 600 a photo is 900 by 600; its original is 3000 wide. */
    async function look(change: Partial<GuestItem> = {}, lang: 'en' | 'ru' = 'en') {
      const r = await open(lang);
      const image = () => r.q('viewer-photo') as HTMLImageElement;
      const load = async () => {
        for (const resized of sizes) resized([{ contentRect: { width: 1000, height: 600 } }]);
        const img = image();
        if (img) {
          Object.defineProperty(img, 'naturalWidth', { value: 1440, configurable: true });
          Object.defineProperty(img, 'naturalHeight', { value: 960, configurable: true });
          img.dispatchEvent(new Event('load'));
        }
        await r.settle();
      };
      await r.openTile(view('x', null, 'y', { ...LARGE, ...change }));
      await load();
      const width = () => Math.round(parseFloat(image().style.width || '900'));
      const send = async (type: string, x: number) => {
        const at = { clientX: x, clientY: 300, bubbles: true, cancelable: true };
        image().dispatchEvent(new MouseEvent(type, at));
        await r.settle();
      };
      const drag = async (from: number, to: number) => {
        await send('pointerdown', from);
        await send('pointermove', to);
        await send('pointerup', to);
      };
      return { ...r, image, load, width, send, drag };
    }

    it('the original comes by the link, and with the first zoom only', async () => {
      const r = await look({ pictureVersion: 2 });
      expect(r.q('viewer-original')).toBeNull();
      await r.key('+');
      expect(r.width()).toBe(1350);
      expect(r.src('viewer-original')).toBe(`${LINK}/items/x/file?v=2`);
      r.q('viewer-original')!.dispatchEvent(new Event('error'));
      await r.settle();
      // The preview is enlarged without it.
      expect(r.q('viewer-original')).toBeNull();
      expect(r.width()).toBe(1350);
    });

    it('enlarges the preview of a RAW, which no browser shows', async () => {
      const r = await look({ mime: 'image/x-adobe-dng' });
      await r.key('+');
      expect(r.width()).toBe(1350);
      expect(r.q('viewer-original')).toBeNull();
    });

    it('+ and = zoom in, - zooms out, 0 and Esc show the whole photo, and the next Esc closes', async () => {
      const r = await look();
      await r.key('+');
      await r.key('=');
      expect(r.width()).toBe(2025);
      await r.key('-');
      expect(r.width()).toBe(1350);
      await r.key('0');
      expect(r.image().style.width).toBe('');
      await r.key('+');
      await r.key('Escape');
      expect(r.width()).toBe(900);
      expect(r.router.url).toBe('/s/abc/photos/x');
      await r.key('Escape');
      await vi.waitFor(() => expect(r.router.url).toBe('/s/abc'));
    });

    it('a wheel and a double click zoom, a drag moves, and the next photo is whole', async () => {
      const r = await look();
      const wheel = { deltaY: -100, bubbles: true, cancelable: true };
      r.image().dispatchEvent(new WheelEvent('wheel', wheel));
      await r.settle();
      expect(r.width()).toBe(Math.round(900 * Math.exp(0.15)));
      await r.send('dblclick', 500);
      expect(r.width()).toBe(900);
      await r.send('dblclick', 500);
      expect(r.width()).toBe(3000);
      const left = parseFloat(r.image().style.left);
      await r.drag(900, 100);
      expect(parseFloat(r.image().style.left)).toBeCloseTo(left - 800);
      expect(r.router.url).toBe('/s/abc/photos/x');
      await r.key('ArrowRight');
      await r.answerItem(view('y', 'x', null, LARGE));
      await r.load();
      expect(r.width()).toBe(900);
      expect(r.q('viewer-original')).toBeNull();
      await r.drag(100, 900);
      expect(r.router.url).toBe('/s/abc/photos/x');
    });

    it('the buttons zoom, and stop at the whole photo and at the limit', async () => {
      const r = await look({}, 'ru');
      const [zoomOut, zoomIn] = [r.q('guest-zoom-out')!, r.q('guest-zoom-in')!];
      expect(zoomIn.getAttribute('aria-label')).toBe('Приблизить');
      expect(zoomOut.getAttribute('aria-label')).toBe('Отдалить');
      const stopped = () => [zoomOut, zoomIn].map((b) => b.getAttribute('aria-disabled'));
      expect(stopped()).toEqual(['true', null]);
      await r.click('guest-zoom-in');
      expect(r.width()).toBe(1350);
      expect(stopped()).toEqual([null, null]);
      for (let i = 0; i < 6; i++) await r.key('+');
      expect(r.width()).toBe(6000);
      expect(stopped()).toEqual([null, 'true']);
      await r.click('guest-zoom-out');
      expect(r.width()).toBe(4000);
    });

    it('a video has none of it', async () => {
      const r = await look({ kind: 'video', mime: 'video/mp4', video: { status: 'ready' } });
      const action = () => r.q('guest-stage')!.style.touchAction;
      expect(action()).toBe('pan-y pinch-zoom');
      await r.key('+');
      expect(r.q('guest-zoom-in')).toBeNull();
      expect(r.q('viewer-original')).toBeNull();
      // The one that comes next may be a photo: a pinch is for it already.
      await r.key('ArrowRight');
      await r.answerItem(view('y', 'x', null, LARGE));
      expect(action()).toBe('none');
      expect(r.q('guest-zoom-in')).not.toBeNull();
    });
  });
});
