import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GuestAlbum, GuestItem } from '../data-access';
import { SHARED_ALBUM_ROUTES } from './shared-album.routes';
import { FEATURE, UI, aGuestAlbum, aGuestItem, fileLoader, literalText } from './testing';

@Component({ template: '' })
class Elsewhere {}

const LINK = '/api/v1/links/abc';
const GONE = { code: 'NOT_FOUND', params: {} };

async function setup(lang: 'en' | 'ru' | null = 'en', address = '/s/abc') {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      provideIcons(),
      fileLoader,
      provideRouter([
        { path: 's/:secret', children: SHARED_ALBUM_ROUTES },
        { path: 'elsewhere', component: Elsewhere },
      ]),
    ],
  });
  if (lang) TestBed.inject(AppearanceService).setLang(lang);
  const http = TestBed.inject(HttpTestingController);
  /** The address of every request but those for icons and texts. */
  const asked: string[] = [];
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(address);
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
  };
  await settle();
  const host = harness.fixture.nativeElement as HTMLElement;
  const q = (test: string) => host.querySelector<HTMLElement>(`[data-test="${test}"]`);
  const answer = async (url: string, body: object) => {
    const request = http.expectOne(url);
    asked.push(request.request.url);
    request.flush(body);
    await settle();
  };
  const refuse = async (url: string, status: number) => {
    const request = http.expectOne(url);
    asked.push(request.request.url);
    if (status === 0) request.error(new ProgressEvent('error'));
    else request.flush(GONE, { status, statusText: 'No' });
    await settle();
  };
  const open = async (
    items: GuestItem[] = [aGuestItem('x'), aGuestItem('y')],
    album: GuestAlbum = aGuestAlbum(),
    nextCursor: string | null = null,
  ) => {
    await answer(LINK, album);
    await answer(`${LINK}/items`, { items, nextCursor });
  };
  const click = async (test: string) => {
    q(test)!.click();
    await settle();
  };
  const pictures = () =>
    [...host.querySelectorAll('img')].flatMap((img) => [
      img.getAttribute('src')!,
      ...(img.getAttribute('srcset') ?? '')
        .split(', ')
        .filter(Boolean)
        .map((one) => one.split(' ')[0]!),
    ]);
  return { harness, http, asked, host, q, answer, refuse, open, click, settle, pictures };
}

const referrer = () => document.head.querySelector('meta[name="referrer"]');

describe('SharedAlbumPage', () => {
  beforeEach(() => {
    document.title = 'Swarm Keeper';
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  it('shows the cover, title, count and dates, then the photos', async () => {
    const r = await setup();
    await r.open([
      aGuestItem('x', { takenAt: { local: '2026-07-03T10:00:00.000', offset: null } }),
      aGuestItem('y', { kind: 'video', durationMs: 24_000 }),
    ]);
    expect(r.q('cover')!.querySelector('img')!.getAttribute('src')).toBe(
      `${LINK}/items/cover/preview?v=2`,
    );
    expect(r.q('cover')!.querySelector('h1')!.textContent).toBe('Baikal, summer 2026');
    expect(r.q('count')!.textContent).toBe('48 photos and videos');
    // The dash stands between thin spaces.
    expect(r.q('dates')!.textContent!.replace(/\s/g, ' ')).toBe('July 3 – 9, 2026');
    const tiles = [...r.host.querySelectorAll('[data-test="guest-tile"]')];
    expect(tiles.map((one) => one.getAttribute('data-id'))).toEqual(['x', 'y']);
    expect(tiles[0]!.querySelector('img')!.alt).toBe('Photo, July 3, 2026');
    expect(tiles[1]!.textContent).toContain('0:24');
    // Photos open in the viewer, which there is none of yet; nothing else leads anywhere either.
    expect(r.host.querySelectorAll('a[href], [data-test="tile-check"]')).toHaveLength(0);
  });

  it('shows one date for one day, and none when it is not known', async () => {
    let r = await setup();
    await r.open([], aGuestAlbum({ firstDay: '2026-07-03', lastDay: '2026-07-03' }));
    expect(r.q('dates')!.textContent).toBe('July 3, 2026');
    r = await setup();
    await r.open([], aGuestAlbum({ firstDay: null, lastDay: null }));
    expect(r.q('dates')).toBeNull();
  });

  it('is there without a cover, and with one whose picture does not load', async () => {
    let r = await setup();
    await r.open([aGuestItem('x')], aGuestAlbum({ cover: null }));
    expect(r.q('cover')!.querySelector('img')).toBeNull();
    expect(r.q('cover')!.textContent).toContain('Baikal, summer 2026');

    r = await setup();
    await r.open();
    r.q('cover')!.querySelector('img')!.dispatchEvent(new Event('error'));
    await r.settle();
    expect(r.q('cover')!.querySelector('img')).toBeNull();
    expect(r.q('cover')!.textContent).toContain('Baikal, summer 2026');
  });

  it('asks for pictures of the link only', async () => {
    const r = await setup();
    await r.open([aGuestItem('x'), aGuestItem('y')], aGuestAlbum(), 'c1');
    await r.click('load-more');
    await r.answer(`${LINK}/items?cursor=c1`, { items: [aGuestItem('z')], nextCursor: null });
    expect(r.pictures()).toHaveLength(1 + 3 * 3);
    expect(r.pictures().filter((url) => !url.startsWith(`${LINK}/items/`))).toEqual([]);
    expect(r.asked).toEqual([LINK, `${LINK}/items`, `${LINK}/items`]);
    // Nothing else was asked for: neither who is looking, nor anything of the archive.
    r.http.verify();
  });

  it('follows the link in the address, its pictures too', async () => {
    const r = await setup();
    await r.open();
    await r.harness.navigateByUrl('/s/x%2Fz');
    await r.settle();
    expect(r.pictures()).toEqual([]);
    expect(document.title).toBe('Swarm Keeper');
    await r.answer('/api/v1/links/x%2Fz', aGuestAlbum({ title: 'Altai' }));
    await r.answer('/api/v1/links/x%2Fz/items', { items: [aGuestItem('x')], nextCursor: null });
    expect(document.title).toBe('Altai');
    expect(r.pictures()).toHaveLength(4);
    expect(r.pictures().every((url) => url.startsWith('/api/v1/links/x%2Fz/items/'))).toBe(true);
  });

  it('opens the album whatever a chat has added to its address', async () => {
    for (const address of ['/s/abc?fbclid=1', '/s/abc/', '/s/abc/and/more']) {
      const r = await setup('en', address);
      await r.open();
      expect(r.q('cover')).not.toBeNull();
    }
  });

  it('says that the album is not available', async () => {
    let r = await setup();
    await r.refuse(`${LINK}/items`, 404);
    saysSo(r);
    expect(document.title).toBe('Swarm Keeper');

    r = await setup();
    await r.open([aGuestItem('x')], aGuestAlbum(), 'c1');
    await r.click('load-more');
    await r.refuse(`${LINK}/items?cursor=c1`, 404);
    saysSo(r);
    expect(document.title).toBe('Swarm Keeper');
  });

  function saysSo(r: Awaited<ReturnType<typeof setup>>) {
    expect(r.q('not-available')!.textContent).toContain('This album is not available');
    expect(r.q('not-available')!.textContent).toContain(
      'The link no longer works. Ask whoever sent it for a new one.',
    );
    expect(r.q('cover')).toBeNull();
    expect(r.host.querySelectorAll('a, button, img')).toHaveLength(0);
  }

  it('offers to try again when the network fails', async () => {
    const r = await setup();
    r.http.expectOne(`${LINK}/items`);
    await r.refuse(LINK, 0);
    expect(r.host.querySelector('[role="alert"]')!.textContent).toContain(
      "Couldn't load the album",
    );
    await r.click('retry');
    expect(r.host.querySelector('[role="alert"]')).toBeNull();
    await r.open([aGuestItem('x')], aGuestAlbum(), 'c1');
    expect(r.q('cover')).not.toBeNull();

    // A next page that does not come leaves what is shown.
    await r.click('load-more');
    await r.refuse(`${LINK}/items?cursor=c1`, 500);
    expect(r.host.querySelector('[role="alert"]')!.textContent).toContain(
      "Couldn't load the album",
    );
    expect(r.host.querySelectorAll('[data-test="guest-tile"]')).toHaveLength(1);
    expect(r.q('load-more')!.textContent).toContain('Try again');
    await r.click('load-more');
    await r.answer(`${LINK}/items?cursor=c1`, { items: [aGuestItem('y')], nextCursor: null });
    expect(r.host.querySelector('[role="alert"]')).toBeNull();
    expect(r.host.querySelectorAll('[data-test="guest-tile"]')).toHaveLength(2);
  });

  it('keeps the place of the cover while the album loads', async () => {
    const r = await setup();
    const shared = () => r.q('shared-album')!;
    expect(shared().getAttribute('aria-busy')).toBe('true');
    expect(r.q('cover-placeholder')!.getAttribute('aria-hidden')).toBe('true');
    expect(shared().textContent!.trim()).toBe('');
    await r.open();
    expect(r.q('cover-placeholder')).toBeNull();
    expect(shared().hasAttribute('aria-busy')).toBe(false);
  });

  it('says when there are no photos, and does not count them', async () => {
    const r = await setup();
    await r.open([], aGuestAlbum({ count: 0, cover: null, firstDay: null, lastDay: null }));
    expect(r.q('empty')!.textContent).toContain('There are no photos here yet');
    expect(r.q('count')).toBeNull();
    expect(r.q('cover')!.textContent).toContain('Baikal, summer 2026');
  });

  it('goes from photo to photo by the arrows, and reads more at the end', async () => {
    const r = await setup();
    await r.open([aGuestItem('x'), aGuestItem('y')], aGuestAlbum(), 'c1');
    const press = async (key: string) => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      );
      await r.settle();
    };
    r.q('canvas')!.focus();
    await r.settle();
    expect(document.activeElement!.getAttribute('data-id')).toBe('x');
    await press('ArrowRight');
    expect(document.activeElement!.getAttribute('data-id')).toBe('y');
    await press('ArrowRight');
    await r.answer(`${LINK}/items?cursor=c1`, { items: [aGuestItem('z')], nextCursor: null });
    await press('ArrowRight');
    expect(document.activeElement!.getAttribute('data-id')).toBe('z');
  });

  it('keeps the address to itself', async () => {
    const seen: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const { target, addedNodes } of records) {
        if (target.nodeName === 'TITLE') seen.push(`title ${document.title}`);
        for (const node of addedNodes) {
          if (node.nodeName === 'META') seen.push((node as HTMLMetaElement).content);
          if (node instanceof Element && (node.matches('img') || node.querySelector('img'))) {
            seen.push('img');
          }
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });
    const r = await setup();
    await r.open();
    observer.disconnect();
    const first = seen.indexOf('img');
    expect(first).toBeGreaterThan(0);
    expect(seen.slice(0, first)).toContain('no-referrer');
    expect(seen.slice(0, first)).toContain('title Baikal, summer 2026');
    expect(referrer()?.getAttribute('content')).toBe('no-referrer');
    expect(document.title).toBe('Baikal, summer 2026');

    await r.harness.navigateByUrl('/elsewhere');
    await r.settle();
    expect(referrer()).toBeNull();
    expect(document.title).toBe('Swarm Keeper');
  });

  it('counts one', async () => {
    let r = await setup();
    await r.open([aGuestItem('x')], aGuestAlbum({ count: 1 }));
    expect(r.q('count')!.textContent).toBe('1 photo or video');
    r = await setup('ru');
    await r.open([aGuestItem('x')], aGuestAlbum({ count: 1 }));
    expect(r.q('count')!.textContent).toBe('1 фото или видео');
  });

  it("speaks the browser's language", async () => {
    const languages = Object.getOwnPropertyDescriptor(Navigator.prototype, 'languages')!;
    Object.defineProperty(navigator, 'languages', { value: ['ru-RU', 'en'], configurable: true });
    try {
      const r = await setup(null);
      await r.open();
      expect(r.q('count')!.textContent).toBe('48 фото и видео');
      expect(r.q('dates')!.textContent!.replace(/\s/g, ' ')).toBe('3–9 июля 2026 г.');
      expect(document.documentElement.lang).toBe('ru');
    } finally {
      delete (navigator as { languages?: unknown }).languages;
      expect(Object.getOwnPropertyDescriptor(Navigator.prototype, 'languages')).toEqual(languages);
    }
  });

  it('has no literal text in the templates', () => {
    for (const path of [
      `${FEATURE}/shared-album.page.html`,
      `${UI}/album-cover.html`,
      `${UI}/not-available.html`,
    ]) {
      expect(literalText(path), path).toBe('');
    }
  });
});
