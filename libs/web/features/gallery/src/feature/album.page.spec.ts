import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import {
  AppearanceService,
  AuthService,
  DownloadHub,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Album, type AlbumItem, type AlbumStatus, AlbumStore } from '../data-access';
import { ConfirmAlbumDeleteDialog, ConfirmTrashDialog, SharePrivateDialog } from '../ui';
import { AlbumPage } from './album.page';
import { FEATURE, UI, anAlbum, fileLoader, literalText, tile } from './testing';

const item = (id: string, change: Partial<AlbumItem> = {}): AlbumItem => ({
  ...tile(id, '2024-07-01T10:00:00.000'),
  canRemove: true,
  ...change,
});

/** A stand-in for the route's AlbumStore, with the computed values the page reads. */
function fakeStore(o: {
  album?: Album | null;
  items?: AlbumItem[];
  status?: AlbumStatus;
  nextCursor?: string;
}) {
  const items = signal(o.items ?? []);
  const selected = signal<ReadonlySet<string>>(new Set());
  const chosen = computed(() => items().filter((i) => selected().has(i.id)));
  return {
    album: signal(o.album === undefined ? anAlbum('a', { count: items().length }) : o.album),
    items,
    selected,
    status: signal<AlbumStatus>(o.status ?? 'ready'),
    nextCursor: signal(o.nextCursor ?? null),
    loadingMore: signal(false),
    selectedCount: computed(() => selected().size),
    canRemoveSelection: computed(() => chosen().length > 0 && chosen().every((i) => i.canRemove)),
    canDeleteSelection: computed(() => chosen().length > 0 && chosen().every((i) => i.canDelete)),
    selectionVisibility: computed(() => ({
      canChange: chosen().length > 0 && chosen().every((i) => i.canChangeVisibility),
      anyPrivate: chosen().some((i) => i.visibility === 'private'),
      anyFamily: chosen().some((i) => i.visibility === 'family'),
    })),
    open: vi.fn(async () => undefined),
    reload: vi.fn(async () => undefined),
    loadMore: vi.fn(async () => undefined),
    toggle: vi.fn((id: string) => {
      const next = new Set(selected());
      if (!next.delete(id)) next.add(id);
      selected.set(next);
    }),
    clearSelection: vi.fn(() => selected.set(new Set())),
    removeSelected: vi.fn(async () => [...selected()]),
    deleteSelected: vi.fn(async () => [...selected()]),
    setPhotoVisibility: vi.fn(async () => [...selected()]),
    restore: vi.fn(async () => undefined),
    rename: vi.fn(async () => undefined),
    setVisibility: vi.fn<(v: 'private' | 'family', share: boolean) => Promise<void>>(
      async () => undefined,
    ),
    setCover: vi.fn(async () => undefined),
    deleteAlbum: vi.fn(async () => undefined),
  };
}

async function render(
  o: {
    album?: Album | null;
    items?: AlbumItem[];
    status?: AlbumStatus;
    answers?: unknown[];
    permissions?: string[];
    nextCursor?: string;
  } = {},
) {
  TestBed.resetTestingModule();
  const store = fakeStore(o);
  const answers = [...(o.answers ?? [])];
  const dialog = vi.fn<(component: unknown, config: unknown) => { afterClosed: () => unknown }>(
    () => ({ afterClosed: () => of(answers.shift()) }),
  );
  const action = new Subject<void>();
  const snack = vi.fn(() => ({ onAction: () => action }));
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      provideRouter([{ path: 'albums/:albumId', component: AlbumPage }]),
      { provide: AlbumStore, useValue: store },
      { provide: MatDialog, useValue: { open: dialog } },
      { provide: MatSnackBar, useValue: { open: snack } },
      {
        provide: AuthService,
        useValue: {
          permissions: () => o.permissions ?? ['asset:delete', 'album:create'],
        },
      },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl('/albums/a');
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
  };
  await settle();
  const el = harness.routeNativeElement as HTMLElement;
  const q = (test: string) => document.querySelector<HTMLElement>(`[data-test="${test}"]`);
  const click = async (test: string) => {
    q(test)!.click();
    await settle();
  };
  return { store, dialog, snack, action, navigate, el, q, click, settle };
}

describe('AlbumPage', () => {
  afterEach(() => {
    localStorage.clear();
    document.querySelectorAll('.cdk-overlay-container').forEach((n) => n.remove());
  });

  it('opens the album from the route and renders its tiles in order, each opening the viewer under it', async () => {
    const { el, store } = await render({ items: [item('x'), item('y'), item('z')] });
    expect(store.open).toHaveBeenCalledWith('a');
    const links = [...el.querySelectorAll('a[data-test="photo-link"]')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/albums/a/photos/x',
      '/albums/a/photos/y',
      '/albums/a/photos/z',
    ]);
    expect(el.querySelector('[data-test="album-title"]')?.textContent).toContain('Album a');
    expect(el.querySelector('[data-test="album-count"]')?.textContent).toContain('3 photos');
    expect(el.querySelector('[data-test="album-private"]')).toBeNull();
  });

  it('marks a private album with a lock', async () => {
    const { el } = await render({ album: anAlbum('a', { visibility: 'private' }) });
    expect(el.querySelector('[data-test="album-private"]')).not.toBeNull();
  });

  it('menu entries follow canEdit, canDelete and canChangeVisibility', async () => {
    let r = await render({
      album: anAlbum('a', { canEdit: true, canDelete: false, canChangeVisibility: false }),
    });
    await r.click('album-menu');
    expect(r.q('album-rename')).not.toBeNull();
    expect(r.q('album-delete')).toBeNull();
    expect(r.q('album-make-private')).toBeNull();
    expect(r.q('album-make-family')).toBeNull();

    r = await render({ album: anAlbum('a', { visibility: 'private', canEdit: false }) });
    await r.click('album-menu');
    expect(r.q('album-rename')).toBeNull();
    expect(r.q('album-make-family')).not.toBeNull();
    expect(r.q('album-make-private')).toBeNull();
    expect(r.q('album-delete')).not.toBeNull();

    r = await render({
      album: anAlbum('a', { canEdit: false, canDelete: false, canChangeVisibility: false }),
    });
    expect(r.q('album-menu')).toBeNull();
  });

  it('the album menu downloads the album, for a viewer too, unless it is empty', async () => {
    const r = await render({
      album: anAlbum('a', {
        count: 3,
        canEdit: false,
        canDelete: false,
        canChangeVisibility: false,
      }),
      permissions: ['asset:read'],
    });
    const request = vi.spyOn(TestBed.inject(DownloadHub), 'request');
    await r.click('album-menu');
    expect(r.q('album-rename')).toBeNull();
    await r.click('album-download');
    expect(request).toHaveBeenCalledExactlyOnceWith({ albumId: 'a' });

    const empty = await render({ album: anAlbum('a', { count: 0 }) });
    await empty.click('album-menu');
    expect(empty.q('album-download')).toBeNull();
  });

  it('a selection in an album downloads those items', async () => {
    const r = await render({
      items: [item('x', { canRemove: false, canDelete: false }), item('y', { canRemove: false })],
      permissions: ['asset:read'],
    });
    const request = vi.spyOn(TestBed.inject(DownloadHub), 'request');
    r.store.toggle('y');
    await r.settle();
    expect(r.q('selection-remove')).toBeNull();
    await r.click('selection-download');
    expect(request).toHaveBeenCalledExactlyOnceWith({ assetIds: ['y'] });
  });

  it('renames through the album dialog', async () => {
    const r = await render({ answers: [{ title: 'Summer' }] });
    await r.click('album-menu');
    await r.click('album-rename');
    expect(r.dialog.mock.calls[0]).toEqual([
      expect.anything(),
      { data: { mode: 'rename', title: 'Album a' } },
    ]);
    expect(r.store.rename).toHaveBeenCalledWith('Summer');
  });

  it('Remove from album is offered only when every selected item canRemove', async () => {
    const r = await render({ items: [item('x'), item('y', { canRemove: false })] });
    r.store.toggle('x');
    await r.settle();
    expect(r.q('selection-remove')).not.toBeNull();
    r.store.toggle('y');
    await r.settle();
    expect(r.q('selection-remove')).toBeNull();
    r.store.toggle('y');
    await r.settle();
    await r.click('selection-remove');
    expect(r.store.removeSelected).toHaveBeenCalled();
    expect(r.snack).toHaveBeenCalledWith('1 photo removed from the album', undefined, {
      duration: 8000,
    });
  });

  it('Delete in the selection asks for several and offers Undo', async () => {
    const r = await render({ items: [item('x'), item('y')], answers: [true] });
    r.store.toggle('x');
    r.store.toggle('y');
    await r.settle();
    await r.click('selection-more');
    await r.click('selection-delete');
    expect(r.dialog.mock.calls[0]?.[0]).toBe(ConfirmTrashDialog);
    expect(r.store.deleteSelected).toHaveBeenCalled();
    r.action.next();
    expect(r.store.restore).toHaveBeenCalledWith(['x', 'y']);
  });

  it('delete asks, deletes and goes to /albums', async () => {
    const r = await render({ answers: [true] });
    await r.click('album-menu');
    await r.click('album-delete');
    expect(r.dialog.mock.calls[0]).toEqual([
      ConfirmAlbumDeleteDialog,
      { data: { title: 'Album a' } },
    ]);
    expect(r.store.deleteAlbum).toHaveBeenCalled();
    expect(r.navigate).toHaveBeenCalledWith(['/albums']);
  });

  it('a declined delete deletes nothing', async () => {
    const r = await render({ answers: [false] });
    await r.click('album-menu');
    await r.click('album-delete');
    expect(r.store.deleteAlbum).not.toHaveBeenCalled();
  });

  it('Make family with ownPrivateCount 2 asks and sends share', async () => {
    const r = await render({
      album: anAlbum('a', { visibility: 'private', ownPrivateCount: 2 }),
      answers: ['share'],
    });
    await r.click('album-menu');
    await r.click('album-make-family');
    expect(r.dialog.mock.calls[0]).toEqual([
      SharePrivateDialog,
      { data: { count: 2, mode: 'album' } },
    ]);
    expect(r.store.setVisibility).toHaveBeenCalledWith('family', true);
  });

  it('Make family keeping photos private sends no share; cancelling sends nothing', async () => {
    let r = await render({
      album: anAlbum('a', { visibility: 'private', ownPrivateCount: 1 }),
      answers: ['keep'],
    });
    await r.click('album-menu');
    await r.click('album-make-family');
    expect(r.store.setVisibility).toHaveBeenCalledWith('family', false);

    r = await render({
      album: anAlbum('a', { visibility: 'private', ownPrivateCount: 1 }),
      answers: [undefined],
    });
    await r.click('album-menu');
    await r.click('album-make-family');
    expect(r.store.setVisibility).not.toHaveBeenCalled();
  });

  it('ALBUM_HAS_OTHERS_PHOTOS shows the explanation', async () => {
    const r = await render();
    r.store.setVisibility.mockRejectedValue({
      status: 409,
      error: { code: 'ALBUM_HAS_OTHERS_PHOTOS', params: {} },
    });
    await r.click('album-menu');
    await r.click('album-make-private');
    expect(r.store.setVisibility).toHaveBeenCalledWith('private', false);
    expect(r.snack).toHaveBeenCalledWith(
      'Other people added photos to this album, so it stays with the family',
      undefined,
      { duration: 8000 },
    );
  });

  it('rows follow the chosen tile size', async () => {
    const { el, settle } = await render({ items: [item('x')] });
    const row = () => el.querySelector<HTMLElement>('.row')?.style.blockSize;
    expect(row()).toBe('200px');
    el.querySelector<HTMLElement>('[data-test="tiles-small"] button')!.click();
    await settle();
    expect(row()).toBe('120px');
  });

  it('is not empty while there is more to load', async () => {
    const { el } = await render({ items: [], nextCursor: 'next' });
    expect(el.querySelector('[data-test="album-empty"]')).toBeNull();
    expect(el.querySelector('[data-test="load-more"]')).not.toBeNull();
  });

  it('loads the next page when the end comes near', async () => {
    // The browser reports the button as soon as it is watched: it is in view.
    const watched: unknown[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
        observe(el: unknown) {
          watched.push(el);
          queueMicrotask(() => this.report([{ isIntersecting: true }]));
        }
        disconnect() {}
      },
    );
    try {
      const { el, store } = await render({ items: [item('x')], nextCursor: 'next' });
      expect(watched[0]).toBe(el.querySelector('[data-test="load-more"]'));
      expect(store.loadMore).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('an empty album says how to add photos', async () => {
    const { el } = await render({ items: [] });
    expect(el.querySelector('[data-test="tile-size"]')).toBeNull();
    expect(el.querySelector('[data-test="album-empty"]')).not.toBeNull();
  });

  it('a missing album links back to the albums', async () => {
    const { el } = await render({ album: null, status: 'missing' });
    const back = el.querySelector('[data-test="album-missing"] a');
    expect(back?.getAttribute('href')).toBe('/albums');
    expect(el.querySelector('[data-test="album-menu"]')).toBeNull();
  });

  it('templates have no literal text', () => {
    expect(literalText(`${FEATURE}/album.page.html`)).toBe('');
    expect(literalText(`${UI}/confirm-album-delete.dialog.html`)).toBe('');
    expect(literalText(`${UI}/share-private.dialog.html`)).toBe('');
  });
});
