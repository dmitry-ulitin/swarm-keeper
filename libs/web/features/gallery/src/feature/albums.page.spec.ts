import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Router, provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { type Album, AlbumsStore } from '../data-access';
import { AlbumFormDialog } from '../ui';
import { AlbumsPage } from './albums.page';
import { FEATURE, UI, anAlbum, fileLoader, literalText } from './testing';

async function render(
  o: {
    albums?: Album[];
    permissions?: string[];
    status?: 'loading' | 'ready' | 'error';
    personal?: boolean;
    answer?: { title: string; visibility: 'private' | 'family' } | undefined;
  } = {},
) {
  const albums = signal(o.albums ?? []);
  const store = {
    albums,
    status: signal(o.status ?? 'ready'),
    load: vi.fn(async () => undefined),
    create: vi.fn(async (input: { title: string; visibility: 'private' | 'family' }) =>
      anAlbum('new', input),
    ),
  };
  const dialog = vi.fn(() => ({ afterClosed: () => of(o.answer) }));
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      {
        provide: AuthService,
        useValue: {
          permissions: () => o.permissions ?? ['album:read', 'album:create'],
          personal: () => o.personal ?? false,
        },
      },
      { provide: MatDialog, useValue: { open: dialog } },
    ],
  });
  TestBed.overrideComponent(AlbumsPage, {
    set: { providers: [{ provide: AlbumsStore, useValue: store }] },
  });
  TestBed.inject(AppearanceService).setLang('en');
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const fixture = TestBed.createComponent(AlbumsPage);
  await fixture.whenStable();
  return { el: fixture.nativeElement as HTMLElement, store, dialog, navigate, fixture };
}

describe('AlbumsPage', () => {
  it('lists albums with their covers, counts and a lock on private ones', async () => {
    const { el, store } = await render({
      albums: [
        anAlbum('a', { title: 'Trip', count: 1, coverAssetId: 'p1', coverPictureVersion: 3 }),
        anAlbum('b', { title: 'Mine', count: 12, visibility: 'private' }),
      ],
    });
    expect(store.load).toHaveBeenCalled();
    const cards = Array.from(el.querySelectorAll('[data-test="album-card"]'));
    expect(cards.map((c) => c.getAttribute('href'))).toEqual(['/albums/a', '/albums/b']);
    expect(cards[0]!.textContent).toContain('Trip');
    expect(cards[0]!.textContent).toContain('1 photo');
    expect(cards[1]!.textContent).toContain('12 photos');
    expect(cards[0]!.querySelector('img')?.getAttribute('src')).toBe(
      '/api/v1/assets/p1/thumb?size=512&v=3',
    );
    expect(cards[1]!.querySelector('img')).toBeNull();
    expect(cards[0]!.querySelector('[data-test="album-private"]')).toBeNull();
    expect(cards[1]!.querySelector('[data-test="album-private"]')).not.toBeNull();
  });

  it('a lock does not say that only you see an album that friends see by a link', async () => {
    const { el } = await render({
      albums: [
        anAlbum('a', { visibility: 'private' }),
        anAlbum('b', { visibility: 'private', linkOpen: true }),
      ],
    });
    const locks = [...el.querySelectorAll('[data-test="album-private"]')];
    expect(locks.map((lock) => lock.getAttribute('aria-label'))).toEqual([
      'Only you see this album',
      'Private album',
    ]);
  });

  it('shows the empty state with New album for a member, without it for a viewer', async () => {
    const member = await render();
    expect(member.el.querySelector('[data-test="albums-empty"]')).not.toBeNull();
    expect(member.el.querySelector('[data-test="new-album"]')).not.toBeNull();
    TestBed.resetTestingModule();
    const viewer = await render({ permissions: ['album:read'] });
    expect(viewer.el.querySelector('[data-test="albums-empty"]')).not.toBeNull();
    expect(viewer.el.querySelector('[data-test="new-album"]')).toBeNull();
  });

  it('New album asks for a title, creates it and opens it', async () => {
    const { el, store, dialog, navigate, fixture } = await render({
      answer: { title: 'Trip', visibility: 'family' },
    });
    (el.querySelector('[data-test="new-album"]') as HTMLElement).click();
    await fixture.whenStable();
    expect(dialog).toHaveBeenCalledWith(AlbumFormDialog, expect.anything());
    expect(store.create).toHaveBeenCalledWith({ title: 'Trip', visibility: 'family' });
    expect(navigate).toHaveBeenCalledWith(['/albums', 'new']);
  });

  it('in a personal archive cards have no lock, and the form asks only for a title', async () => {
    const { el, dialog, fixture } = await render({
      albums: [anAlbum('a', { visibility: 'private' })],
      personal: true,
    });
    expect(el.querySelector('[data-test="album-card"]')).not.toBeNull();
    expect(el.querySelector('[data-test="album-private"]')).toBeNull();
    (el.querySelector('[data-test="new-album"]') as HTMLElement).click();
    await fixture.whenStable();
    expect(dialog).toHaveBeenCalledWith(expect.anything(), {
      data: { mode: 'create', personal: true },
    });
  });

  it('Cancel creates nothing', async () => {
    const { el, store, fixture } = await render({ answer: undefined });
    (el.querySelector('[data-test="new-album"]') as HTMLElement).click();
    await fixture.whenStable();
    expect(store.create).not.toHaveBeenCalled();
  });

  it('a failed load offers a retry', async () => {
    const { el, store } = await render({ status: 'error' });
    (el.querySelector('[data-test="albums-retry"]') as HTMLElement).click();
    expect(store.load).toHaveBeenCalledTimes(2);
  });

  it('has no literal text in its templates', () => {
    expect(literalText(`${FEATURE}/albums.page.html`)).toBe('');
    expect(literalText(`${UI}/album-card.html`)).toBe('');
    expect(literalText(`${UI}/album-form.dialog.html`)).toBe('');
  });
});
