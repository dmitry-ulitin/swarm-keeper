import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type Album,
  type AlbumLink,
  AlbumLinkApi,
  AlbumStore,
  FavoriteMarks,
} from '../data-access';
import { AlbumCard } from '../ui';
import { AlbumPage } from './album.page';
import { PhotoPlacing } from './photo-placing';
import { PhotoTagging } from './photo-tagging';
import { UI, anAlbum, fileLoader, literalText } from './testing';

const URL_1 = 'https://archive.example/s/first';
const URL_2 = 'https://archive.example/s/second';

const aLink = (change: Partial<AlbumLink> = {}): AlbumLink => ({
  url: URL_1,
  openedAt: '2027-01-01T12:00:00.000Z',
  openedBy: 'Dmitry',
  hidden: 0,
  ...change,
});

const linkNotFound = () =>
  new HttpErrorResponse({ status: 404, error: { code: 'LINK_NOT_FOUND', params: {} } });

@Component({ template: '' })
class Elsewhere {}

/** The page over a server that keeps one link, or none. */
async function render(
  o: { album?: Partial<Album>; link?: AlbumLink | null; personal?: boolean } = {},
) {
  TestBed.resetTestingModule();
  const server = { link: o.link ?? null };
  const record = () => anAlbum('a', { count: 3, ...o.album, linkOpen: server.link !== null });
  const album = signal(record());
  const store = {
    album,
    items: signal([]),
    selected: signal(new Set<string>()),
    status: signal('ready'),
    nextCursor: signal(null),
    loadingMore: signal(false),
    selectedCount: signal(0),
    gathering: signal(false),
    open: vi.fn(async () => undefined),
    loadMore: vi.fn(async () => undefined),
    stopGathering: vi.fn(),
    clearSelection: vi.fn(),
    reloadAlbum: vi.fn(async () => album.set(record())),
  };
  const api = {
    get: vi.fn(async () => {
      if (!server.link) throw linkNotFound();
      return server.link;
    }),
    open: vi.fn(async () => (server.link ??= aLink())),
    replace: vi.fn(async () => {
      if (!server.link) throw linkNotFound();
      return (server.link = aLink({ url: URL_2 }));
    }),
    close: vi.fn(async () => {
      server.link = null;
    }),
  };
  const snack = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      provideRouter([
        {
          path: 'albums/:albumId',
          component: AlbumPage,
          children: [{ path: 'photos/:id', component: Elsewhere }],
        },
        { path: 'elsewhere', component: Elsewhere },
      ]),
      { provide: AlbumStore, useValue: store },
      { provide: AlbumLinkApi, useValue: api },
      { provide: MatSnackBar, useValue: { open: snack } },
      { provide: FavoriteMarks, useValue: {} },
      { provide: PhotoTagging, useValue: {} },
      { provide: PhotoPlacing, useValue: {} },
      {
        provide: AuthService,
        useValue: { permissions: () => ['asset:read'], personal: () => o.personal ?? false },
      },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl('/albums/a');
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
  };
  await settle();
  const q = (test: string) => document.querySelector<HTMLElement>(`[data-test="${test}"]`);
  const click = async (test: string) => {
    q(test)!.click();
    await settle();
  };
  const share = async () => {
    await click('album-menu');
    await click('album-share');
  };
  const dialog = () => document.querySelector<HTMLElement>('mat-dialog-container');
  /** The dialog leaves after its closing animation. */
  const closed = async () => {
    await vi.waitFor(() => expect(dialog()).toBeNull());
    await settle();
  };
  const url = () => (q('share-url') as HTMLInputElement | null)?.value;
  const go = async (path: string) => {
    await TestBed.inject(Router).navigateByUrl(path);
    await settle();
  };
  return { server, store, api, snack, q, click, share, dialog, closed, url, settle, go };
}

function clipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

describe('Show to friends', () => {
  afterEach(() => {
    localStorage.clear();
    document.querySelectorAll('.cdk-overlay-container').forEach((n) => n.remove());
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('offers it to who may open the album', async () => {
    let r = await render({ album: { canEdit: false, canDelete: false, count: 0 } });
    await r.click('album-menu');
    expect(r.q('album-share')?.textContent).toContain('Show to friends');

    r = await render({ album: { canOpenLink: false, canCloseLink: false } });
    await r.click('album-menu');
    expect(r.q('album-share')).toBeNull();

    const onlyClose = {
      canOpenLink: false,
      canCloseLink: true,
      canEdit: false,
      canDelete: false,
      canChangeVisibility: false,
      count: 0,
    };
    r = await render({ album: onlyClose });
    expect(r.q('album-menu')).toBeNull();
    r = await render({ album: onlyClose, link: aLink({ url: null }) });
    await r.click('album-menu');
    expect(r.q('album-share')).not.toBeNull();
  });

  it('says what opening means, and only then opens', async () => {
    const what = 'Anyone with the link can view this album';
    const coordinates = 'Originals keep the coordinates';
    const family = 'The family will see that the album is open by link.';
    let r = await render();
    await r.share();
    const text = r.dialog()!.textContent;
    expect(text).toContain(what);
    expect(text).toContain(coordinates);
    expect(text).toContain(family);
    expect(r.api.get).not.toHaveBeenCalled();
    expect(r.api.open).not.toHaveBeenCalled();
    await r.click('share-open');
    expect(r.api.open).toHaveBeenCalledWith('a');
    expect(r.url()).toBe(URL_1);
    expect(r.q('share-url')?.getAttribute('aria-label')).toBe('Link');
    // No space before the title: Material's inline box would set its first line apart.
    expect(r.dialog()!.querySelector('h2')!.textContent).toBe('The album is open by link');
    expect(r.dialog()!.textContent).toContain('Opened January 1, 2027, Dmitry');

    for (const o of [{ album: { visibility: 'private' as const } }, { personal: true }]) {
      r = await render(o);
      await r.share();
      expect(r.dialog()!.textContent).toContain(what);
      expect(r.dialog()!.textContent).toContain(coordinates);
      expect(r.dialog()!.textContent).not.toContain(family);
    }
  });

  it('shows, copies, replaces and closes the link', async () => {
    const written = vi.fn(async () => undefined);
    clipboard(written);
    const r = await render({ link: aLink() });
    await r.share();
    expect(r.api.get).toHaveBeenCalledWith('a');
    expect(r.url()).toBe(URL_1);

    await r.click('share-copy');
    expect(written).toHaveBeenCalledWith(URL_1);
    expect(r.dialog()!.textContent).toContain('Link copied');

    await r.click('share-replace');
    expect(r.api.replace).not.toHaveBeenCalled();
    expect(r.dialog()!.textContent).toContain('The old link will stop working.');
    expect(document.querySelectorAll('mat-dialog-container')).toHaveLength(1);
    await r.click('share-replace');
    expect(r.url()).toBe(URL_2);
    expect(r.dialog()!.textContent).not.toContain('The old link will stop working.');
    expect(r.dialog()!.textContent).not.toContain('Link copied');

    expect(r.q('album-link-open')).not.toBeNull();
    await r.click('share-close');
    expect(r.api.close).toHaveBeenCalledWith('a');
    await r.closed();
    expect(r.store.reloadAlbum).toHaveBeenCalled();
    expect(r.q('album-link-open')).toBeNull();
  });

  it('selects the link for copying by hand where the clipboard is refused', async () => {
    clipboard(async () => {
      throw new Error('denied');
    });
    const r = await render({ link: aLink() });
    await r.share();
    await r.click('share-copy');
    const field = r.q('share-url') as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, URL_1.length]);
    expect(r.dialog()!.textContent).not.toContain('Link copied');
  });

  it('keeps the question until the replacing is answered', async () => {
    const r = await render({ link: aLink() });
    let answer!: (link: AlbumLink) => void;
    r.api.replace.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await r.share();
    await r.click('share-replace');
    await r.click('share-replace');
    expect(r.q('share-keep')?.getAttribute('aria-disabled')).toBe('true');
    await r.click('share-keep');
    expect(r.dialog()!.textContent).toContain('The old link will stop working.');
    expect(r.url()).toBeUndefined();
    answer(aLink({ url: URL_2 }));
    await r.settle();
    expect(r.url()).toBe(URL_2);
  });

  it('leaves the link as it was when the replacing is not wanted', async () => {
    const r = await render({ link: aLink() });
    await r.share();
    await r.click('share-replace');
    await r.click('share-keep');
    expect(r.url()).toBe(URL_1);
    expect(r.api.replace).not.toHaveBeenCalled();
    expect(r.api.open).not.toHaveBeenCalled();
    expect(r.api.close).not.toHaveBeenCalled();
  });

  it.each(['/elsewhere', '/albums/b', '/albums/a/photos/x'])(
    'opens no dialog when the album is left for %s while its link is read',
    async (path) => {
      const r = await render({ link: aLink() });
      let answer!: (link: AlbumLink) => void;
      r.api.get.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      await r.share();
      await r.go(path);
      answer(aLink());
      await r.settle();
      expect(r.dialog()).toBeNull();
    },
  );

  it('says how many friends do not see', async () => {
    let r = await render({ link: aLink({ hidden: 2 }) });
    await r.share();
    expect(r.q('share-hidden')?.textContent?.trim()).toBe(
      'Your private photos and videos friends do not see: 2',
    );

    r = await render({ album: { visibility: 'private' }, link: aLink({ hidden: 3 }) });
    await r.share();
    expect(r.q('share-hidden')?.textContent).toContain(
      "Relatives' photos and videos friends do not see: 3.",
    );

    r = await render({ link: aLink() });
    await r.share();
    expect(r.q('share-hidden')).toBeNull();
  });

  it('shows the date alone where nobody is named', async () => {
    const r = await render({ link: aLink({ openedBy: null }) });
    await r.share();
    expect(r.q('share-opened')?.textContent?.trim()).toBe('Opened January 1, 2027');
  });

  it('copes with a link closed by somebody else', async () => {
    const r = await render({ link: aLink() });
    await r.share();
    r.server.link = null;
    await r.click('share-replace');
    await r.click('share-replace');
    expect(r.dialog()!.textContent).toContain('The link was closed meanwhile.');
    expect(r.url()).toBeUndefined();
    expect(r.q('share-open')).not.toBeNull();
    await r.click('share-cancel');
    await r.closed();
    expect(r.store.reloadAlbum).toHaveBeenCalled();
    expect(r.q('album-link-open')).toBeNull();
  });

  it('says so when the link is gone before the dialog opens', async () => {
    const r = await render({ link: aLink() });
    r.server.link = null;
    await r.share();
    expect(r.dialog()).toBeNull();
    expect(r.snack).toHaveBeenCalledWith(
      'The link was closed meanwhile.',
      undefined,
      expect.anything(),
    );
    expect(r.q('album-link-open')).toBeNull();
  });

  it('says when the link could not be changed, and stays', async () => {
    const r = await render();
    r.api.open.mockRejectedValueOnce(new HttpErrorResponse({ status: 500 }));
    await r.share();
    await r.click('share-open');
    expect(r.dialog()!.textContent).toContain("Couldn't change the link. Try again");
    await r.click('share-open');
    expect(r.url()).toBe(URL_1);
    expect(r.dialog()!.textContent).not.toContain("Couldn't change the link.");
  });

  it('lets an author who is a viewer only close it', async () => {
    const r = await render({
      album: { canOpenLink: false, canCloseLink: true },
      link: aLink({ url: null }),
    });
    await r.share();
    expect(r.q('share-url')).toBeNull();
    expect(r.q('share-copy')).toBeNull();
    expect(r.q('share-replace')).toBeNull();
    await r.click('share-close');
    expect(r.api.close).toHaveBeenCalled();
    await r.closed();
  });

  it('marks an open album on its page and card', async () => {
    for (const personal of [false, true]) {
      const r = await render({ personal, link: aLink() });
      expect(r.q('album-link-open')?.textContent).toContain('Open by link');

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideWebCore(),
          provideIcons(),
          fileLoader,
          provideTranslocoScope('gallery'),
          provideRouter([]),
        ],
      });
      TestBed.inject(AppearanceService).setLang('en');
      const card = TestBed.createComponent(AlbumCard);
      card.componentRef.setInput('album', anAlbum('a', { linkOpen: true }));
      card.componentRef.setInput('locks', !personal);
      await r.settle();
      await card.whenStable();
      const mark = card.nativeElement.querySelector('[data-test="album-link-open"]');
      expect(mark.getAttribute('role')).toBe('img');
      expect(mark.getAttribute('aria-label')).toBe('Open by link');
      expect(mark.getAttribute('aria-hidden')).not.toBe('true');
      card.componentRef.setInput('album', anAlbum('a'));
      await card.whenStable();
      expect(card.nativeElement.querySelector('[data-test="album-link-open"]')).toBeNull();
      card.destroy();
    }
  });

  it('templates have no literal text', () => {
    expect(literalText(`${UI}/share-album.dialog.html`)).toBe('');
  });
});
