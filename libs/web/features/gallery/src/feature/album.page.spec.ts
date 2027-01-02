import { Component, computed, signal } from '@angular/core';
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
  type Gathered,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type Album,
  type AlbumItem,
  type AlbumStatus,
  AlbumStore,
  FavoriteMarks,
} from '../data-access';
import { ConfirmAlbumDeleteDialog, ConfirmTrashDialog, SharePrivateDialog } from '../ui';
import { AlbumPage } from './album.page';
import { HidePhotos } from './hide-photos';
import { PhotoPlacing } from './photo-placing';
import { PhotoTagging } from './photo-tagging';
import { FEATURE, FakeHider, UI, anAlbum, fileLoader, literalText, spoken, tile } from './testing';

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
    allFavoriteSelection: computed(() => chosen().length > 0 && chosen().every((i) => i.favorite)),
    starSelected: vi.fn<(favorite: boolean) => Promise<string[]>>(async () => [...selected()]),
    open: vi.fn(async () => undefined),
    reload: vi.fn(async () => undefined),
    loadMore: vi.fn(async () => undefined),
    toggle: vi.fn((id: string) => {
      const next = new Set(selected());
      if (!next.delete(id)) next.add(id);
      selected.set(next);
    }),
    clearSelection: vi.fn(() => selected.set(new Set())),
    unselect: vi.fn((ids: readonly string[]) =>
      selected.set(new Set([...selected()].filter((id) => !ids.includes(id)))),
    ),
    gathering: signal(false),
    allSelected: computed(() => items().length > 0 && selected().size === items().length),
    selectTo: vi.fn<(id: string) => Promise<Gathered>>(async () => 'done'),
    selectAll: vi.fn<() => Promise<Gathered>>(async () => 'done'),
    stretch: vi.fn<(from: string, to: string, fresh: boolean) => void>(),
    stopGathering: vi.fn(),
    removeSelected: vi.fn(async () => [...selected()]),
    deleteSelected: vi.fn(async () => [...selected()]),
    setPhotoVisibility: vi.fn<
      (v: 'private' | 'family', ids?: readonly string[], leaveAlbums?: boolean) => Promise<string[]>
    >(async (_, ids) => [...(ids ?? selected())]),
    patchVisibility: vi.fn(),
    restore: vi.fn(async () => undefined),
    rename: vi.fn(async () => undefined),
    setVisibility: vi.fn<(v: 'private' | 'family', share: boolean) => Promise<void>>(
      async () => undefined,
    ),
    setCover: vi.fn(async () => undefined),
    deleteAlbum: vi.fn(async () => undefined),
  };
}

@Component({ template: '' })
class Viewer {}

async function render(
  o: {
    album?: Album | null;
    items?: AlbumItem[];
    status?: AlbumStatus;
    answers?: unknown[];
    permissions?: string[];
    nextCursor?: string;
    personal?: boolean;
    hider?: FakeHider;
    /** The ids done with, once Tags has asked. */
    tagging?: (ids: readonly string[]) => Promise<string[]>;
    placing?: (ids: readonly string[]) => Promise<string[]>;
  } = {},
) {
  TestBed.resetTestingModule();
  const store = fakeStore(o);
  const hider = o.hider ?? new FakeHider();
  const answers = [...(o.answers ?? [])];
  const dialog = vi.fn<(component: unknown, config: unknown) => { afterClosed: () => unknown }>(
    () => ({ afterClosed: () => of(answers.shift()) }),
  );
  const action = new Subject<void>();
  const snack = vi.fn(() => ({ onAction: () => action, dismiss: vi.fn() }));
  const marks = vi.fn<(ids: readonly string[], favorite: boolean) => Promise<string[]>>(
    async (ids) => [...ids],
  );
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
          children: [{ path: 'photos/:id', component: Viewer }],
        },
      ]),
      { provide: AlbumStore, useValue: store },
      { provide: MatDialog, useValue: { open: dialog } },
      { provide: HidePhotos, useValue: hider },
      { provide: MatSnackBar, useValue: { open: snack } },
      { provide: FavoriteMarks, useValue: { set: marks } },
      { provide: PhotoTagging, useValue: { selection: o.tagging ?? (async () => []) } },
      { provide: PhotoPlacing, useValue: { open: o.placing ?? (async () => []) } },
      {
        provide: AuthService,
        useValue: {
          permissions: () => o.permissions ?? ['asset:delete', 'album:create'],
          personal: () => o.personal ?? false,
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
  return { store, hider, dialog, snack, marks, action, navigate, el, q, click, settle, harness };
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

  it.each([
    [false, 'Only you see this album'],
    [true, 'Private album'],
  ])('marks a private album with a lock; open by link: %s', async (linkOpen, label) => {
    const { q } = await render({ album: anAlbum('a', { visibility: 'private', linkOpen }) });
    expect(spoken(q('album-private'))).toBe(label);
    expect(q('album-link-open') !== null).toBe(linkOpen);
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
      album: anAlbum('a', {
        canEdit: false,
        canDelete: false,
        canChangeVisibility: false,
        canOpenLink: false,
      }),
    });
    expect(r.q('album-menu')).toBeNull();
  });

  describe('in a personal archive', () => {
    const own = { canEdit: true, canDelete: true, canChangeVisibility: true, count: 1 };

    it.each(['private', 'family'] as const)('a %s album says nothing of who sees it', async (v) => {
      const items = [item('p1', { visibility: v })];
      const { q, click, el } = await render({
        personal: true,
        album: anAlbum('a', { ...own, visibility: v }),
        items,
        permissions: ['asset:read', 'asset:delete', 'album:create'],
      });
      expect(q('album-private')).toBeNull();
      expect(el.querySelector('[data-test="tile-private"]')).toBeNull();
      await click('album-menu');
      expect(q('album-rename')).not.toBeNull();
      expect(q('album-make-family')).toBeNull();
      expect(q('album-make-private')).toBeNull();
    });

    it('an album with nothing else to do has no menu', async () => {
      const { q } = await render({
        personal: true,
        album: anAlbum('a', { count: 0, canEdit: false, canDelete: false, canOpenLink: false }),
      });
      expect(q('album-menu')).toBeNull();
    });

    it('a missing album may only have been deleted', async () => {
      const { q } = await render({ personal: true, album: null, status: 'missing' });
      expect(q('album-missing')?.textContent).toContain('may have been deleted');
      expect(q('album-missing')?.textContent).not.toContain('private');
    });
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

  it('Tags is in More for whoever may upload; what is done with is let go', async () => {
    const tagging = vi.fn(async () => ['x']);
    const items = ['x', 'y'].map((id) => item(id, { canChangeVisibility: false }));
    const viewer = await render({ items, tagging, permissions: ['asset:read'] });
    viewer.store.toggle('x');
    await viewer.settle();
    await viewer.click('selection-more');
    expect(viewer.q('selection-tags')).toBeNull();
    document.querySelectorAll('.cdk-overlay-container').forEach((n) => n.remove());
    const r = await render({ items, tagging, permissions: ['asset:read', 'asset:create'] });
    r.store.toggle('x');
    r.store.toggle('y');
    await r.settle();
    await r.click('selection-more');
    await r.click('selection-tags');
    expect(tagging).toHaveBeenCalledExactlyOnceWith(['x', 'y']);
    expect([...r.store.selected()]).toEqual(['y']);
  });

  it('a viewer has Tags and Place when every selected photo is their own', async () => {
    const items = [
      item('x', { canChangeVisibility: true }),
      item('y', { canChangeVisibility: false }),
    ];
    const r = await render({ items, permissions: ['asset:read'] });
    r.store.toggle('x');
    await r.settle();
    await r.click('selection-more');
    expect(r.q('selection-tags')).not.toBeNull();
    expect(r.q('selection-place')).not.toBeNull();
    r.store.toggle('y');
    await r.settle();
    expect(r.q('selection-tags')).toBeNull();
    expect(r.q('selection-place')).toBeNull();
  });

  it('Place is in More beside Tags; what is done with is let go', async () => {
    const placing = vi.fn(async () => ['x']);
    const items = [item('x'), item('y')];
    const r = await render({ items, placing, permissions: ['asset:read', 'asset:create'] });
    r.store.toggle('x');
    r.store.toggle('y');
    await r.settle();
    await r.click('selection-more');
    await r.click('selection-place');
    expect(placing).toHaveBeenCalledExactlyOnceWith(['x', 'y']);
    expect([...r.store.selected()]).toEqual(['y']);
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

  it('Make family without private photos asks nothing; cancelling the question sends nothing', async () => {
    let r = await render({ album: anAlbum('a', { visibility: 'private' }) });
    await r.click('album-menu');
    await r.click('album-make-family');
    expect(r.dialog).not.toHaveBeenCalled();
    expect(r.store.setVisibility).toHaveBeenCalledWith('family', false);

    r = await render({
      album: anAlbum('a', { visibility: 'private', ownPrivateCount: 1 }),
      answers: [undefined],
    });
    await r.click('album-menu');
    await r.click('album-make-family');
    expect(r.store.setVisibility).not.toHaveBeenCalled();
  });

  it('Make private says that the link for friends was closed, when there was one', async () => {
    const r = await render({ album: anAlbum('a', { linkOpen: true }) });
    // As the store: the answer of the server takes the place of the album.
    r.store.setVisibility.mockImplementation(async (visibility) =>
      r.store.album.set(anAlbum('a', { visibility, linkOpen: false })),
    );
    expect(r.q('album-link-open')).not.toBeNull();
    await r.click('album-menu');
    await r.click('album-make-private');
    expect(r.store.setVisibility).toHaveBeenCalledWith('private', false);
    expect(r.snack).toHaveBeenCalledExactlyOnceWith(
      'The album is private now. The link for friends was closed.',
      undefined,
      { duration: 8000 },
    );
    expect(r.q('album-link-open')).toBeNull();
  });

  it.each([
    [false, 'The album is private now. The family still sees its photos.'],
    [
      true,
      'The album is private now. The family still sees its photos. The link for friends was closed.',
    ],
  ])(
    'Make private says that the family still sees the photos; a link: %s',
    async (linkOpen, text) => {
      const r = await render({ album: anAlbum('a', { count: 2, linkOpen }) });
      await r.click('album-menu');
      await r.click('album-make-private');
      expect(r.snack).toHaveBeenCalledExactlyOnceWith(text, undefined, { duration: 8000 });
    },
  );

  it('Make private says nothing of a link that was not there, or is still open', async () => {
    let r = await render();
    await r.click('album-menu');
    await r.click('album-make-private');
    expect(r.store.setVisibility).toHaveBeenCalledWith('private', false);
    expect(r.snack).not.toHaveBeenCalled();

    r = await render({ album: anAlbum('a', { linkOpen: true }) });
    r.store.setVisibility.mockRejectedValue({ status: 500 });
    await r.click('album-menu');
    await r.click('album-make-private');
    expect(r.snack).toHaveBeenCalledExactlyOnceWith(
      'Could not change the album. Try again',
      undefined,
      { duration: 8000 },
    );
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

  describe('ranges, Select all and the keyboard', () => {
    const READ = { permissions: ['asset:read'] };
    const three = () => [item('x'), item('y'), item('z')];
    const press = (key: string, o: KeyboardEventInit = {}, on?: EventTarget) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...o });
      (on ?? document.activeElement!).dispatchEvent(event);
      return event;
    };
    const focused = () => (document.activeElement as HTMLElement).dataset['id'];

    /** The page in the document, with the focus on its first photo. */
    async function entered(o: Parameters<typeof render>[0] = {}) {
      const page = await render({ items: three(), ...READ, ...o });
      document.body.append(page.harness.fixture.nativeElement as HTMLElement);
      page.q('canvas')!.focus();
      await page.settle();
      return page;
    }

    it('stars tiles, with F too, and a selection; never with an Undo', async () => {
      const r = await entered({ items: [item('x', { favorite: true }), item('y')] });
      r.el.querySelector<HTMLElement>('[data-id="y"] [data-test="tile-star"]')!.click();
      press('f', { code: 'KeyF' });
      expect(r.marks.mock.calls).toEqual([
        [['y'], true],
        [['x'], false],
      ]);
      r.store.toggle('x');
      await r.settle();
      press('f', { code: 'KeyF' }, r.el.querySelector('[data-id="x"]')!);
      expect(r.marks).toHaveBeenCalledTimes(2);
      await r.click('selection-more');
      await r.click('selection-favorite');
      expect(r.store.starSelected.mock.calls).toEqual([[false]]);
      expect(r.snack).not.toHaveBeenCalled();
    });

    it('the lock on an own tile switches who sees it, with Undo', async () => {
      const r = await entered({
        items: [
          item('x', { visibility: 'private', canChangeVisibility: true }),
          item('y', { visibility: 'family', canChangeVisibility: false }),
        ],
      });
      const lock = (id: string) =>
        r.el.querySelector<HTMLElement>(`[data-id="${id}"] [data-test="tile-lock"]`);
      expect(lock('y')).toBeNull();
      lock('x')!.click();
      await r.settle();
      expect(r.store.setPhotoVisibility.mock.calls).toEqual([['family', ['x'], false]]);
      expect(r.snack).toHaveBeenCalledTimes(1);
      r.action.next();
      expect(r.store.setPhotoVisibility).toHaveBeenLastCalledWith('private', ['x'], true);
    });

    describe('hiding photos that are in family albums', () => {
      const albums = [{ id: 'a', title: 'Album a', assetIds: ['x'] }];
      const hide = async (o: Partial<FakeHider>) => {
        const hider = Object.assign(new FakeHider(), o);
        const r = await entered({ items: [item('x'), item('y')], hider });
        r.el.querySelector<HTMLElement>('[data-id="x"] [data-test="tile-lock"]')!.click();
        await r.settle();
        return r;
      };

      it('asks first; Undo shows them, puts them back and reads the album again', async () => {
        const r = await hide({ albums });
        expect(r.hider.ask).toHaveBeenCalledExactlyOnceWith(['x']);
        expect(r.store.setPhotoVisibility.mock.calls).toEqual([['private', ['x'], true]]);
        r.action.next();
        await r.settle();
        expect(r.store.setPhotoVisibility).toHaveBeenLastCalledWith('family', ['x'], false);
        expect(r.hider.putBack).toHaveBeenCalledExactlyOnceWith(albums, ['x']);
        expect(r.store.reload).toHaveBeenCalledTimes(1);
      });

      it('changes nothing when cancelled, and the lock works again', async () => {
        const r = await hide({ albums: null });
        expect(r.store.setPhotoVisibility).not.toHaveBeenCalled();
        r.el.querySelector<HTMLElement>('[data-id="x"] [data-test="tile-lock"]')!.click();
        await r.settle();
        expect(r.hider.ask).toHaveBeenCalledTimes(2);
      });

      it('offers no Undo to who could not put them back', async () => {
        const r = await hide({ albums, mayAdd: false });
        expect(r.snack).toHaveBeenCalledExactlyOnceWith('1 item is now private', undefined, {
          duration: 8000,
        });
      });

      it('says so when they could not be put back', async () => {
        const r = await hide({ albums });
        r.hider.putBack.mockRejectedValueOnce({ status: 404 });
        r.action.next();
        await r.settle();
        expect(r.snack).toHaveBeenLastCalledWith(
          'Could not change who sees them. Try again',
          undefined,
          { duration: 8000 },
        );
      });

      it('asks about the whole selection at once', async () => {
        const r = await render({ items: [item('x'), item('y')] });
        r.store.toggle('x');
        r.store.toggle('y');
        await r.settle();
        await r.click('selection-more');
        await r.click('selection-hide');
        expect(r.hider.ask).toHaveBeenCalledExactlyOnceWith(['x', 'y']);
        expect(r.store.setPhotoVisibility).toHaveBeenCalledExactlyOnceWith(
          'private',
          ['x', 'y'],
          false,
        );
        expect(r.store.selectedCount()).toBe(0);
      });
    });

    it('Select all is in the album menu, for a viewer too, unless the album is empty', async () => {
      const album = { canEdit: false, canDelete: false, canChangeVisibility: false };
      const r = await render({
        items: three(),
        album: anAlbum('a', { count: 3, ...album }),
        ...READ,
      });
      await r.click('album-menu');
      await r.click('album-select-all');
      expect(r.store.selectAll).toHaveBeenCalledTimes(1);
      const empty = await render({ album: anAlbum('a', { count: 0 }), ...READ });
      await empty.click('album-menu');
      expect(empty.q('album-select-all')).toBeNull();
    });

    it('Select all is in More of the selection until everything is selected', async () => {
      const r = await render({ items: three(), ...READ });
      r.store.toggle('x');
      await r.settle();
      await r.click('selection-more');
      await r.click('selection-all');
      expect(r.store.selectAll).toHaveBeenCalledTimes(1);
      r.store.toggle('y');
      r.store.toggle('z');
      await r.settle();
      expect(r.q('selection-all')).toBeNull();
    });

    it('the bar shows while gathering, Cancel stops it, and a failure says so', async () => {
      const r = await render({ items: three(), ...READ });
      r.store.gathering.set(true);
      await r.settle();
      await r.click('selection-stop');
      expect(r.store.stopGathering).toHaveBeenCalledTimes(1);
      r.store.gathering.set(false);
      r.store.selectAll.mockResolvedValueOnce('failed');
      await r.settle();
      await r.click('album-menu');
      await r.click('album-select-all');
      expect(r.snack).toHaveBeenCalledWith(
        'Could not load all the photos. The selection has not changed',
        undefined,
        expect.anything(),
      );
    });

    it('Shift+click selects to the photo', async () => {
      const r = await render({ items: three(), ...READ });
      const link = r.el.querySelector<HTMLElement>('[data-id="z"]')!;
      link.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }),
      );
      expect(r.store.selectTo.mock.calls).toEqual([['z']]);
      expect(r.store.toggle).not.toHaveBeenCalled();
    });

    it('the tiles are one tab stop; arrows, Space and Shift+arrow work as on the timeline', async () => {
      const r = await entered();
      expect(r.q('canvas')!.getAttribute('aria-label')).toBe('Photos');
      expect(focused()).toBe('x');
      press('ArrowRight');
      await r.settle();
      expect(focused()).toBe('y');
      const stops = Array.from(r.el.querySelectorAll<HTMLElement>('[data-id], [data-id] button'));
      expect(stops.filter((stop) => stop.tabIndex === 0).map((stop) => stop.dataset['id'])).toEqual(
        ['y'],
      );
      press(' ');
      expect(r.store.toggle.mock.calls).toEqual([['y']]);
      press('ArrowRight', { shiftKey: true });
      expect(r.store.stretch.mock.calls).toEqual([['y', 'z', true]]);
    });

    it('Enter opens the photo over the album, while selecting too', async () => {
      const r = await entered();
      r.store.toggle('y');
      await r.settle();
      press('Enter');
      expect(r.navigate).toHaveBeenCalledWith(['/albums', 'a', 'photos', 'x'], {
        state: { fromAlbum: true },
      });
    });

    it('at the last loaded row an arrow loads the next page, and the focus stays', async () => {
      const r = await entered({ nextCursor: 'c1' });
      r.store.loadMore.mockClear();
      press('ArrowUp');
      expect(r.store.loadMore).not.toHaveBeenCalled();
      press('ArrowDown');
      expect(r.store.loadMore).toHaveBeenCalledTimes(1);
      expect(focused()).toBe('x');
    });

    it('Delete asks as the bar does, and needs the right to every photo', async () => {
      const r = await render({ items: [...three(), item('w', { canDelete: false })], ...READ });
      r.store.toggle('x');
      await r.settle();
      press('Delete', {}, document.body);
      await r.settle();
      expect(r.dialog).not.toHaveBeenCalled();
      expect(r.store.deleteSelected).toHaveBeenCalledTimes(1);
      r.store.toggle('y');
      await r.settle();
      press('Backspace', {}, document.body);
      await r.settle();
      expect(r.dialog).toHaveBeenCalledTimes(1);
      r.store.toggle('w');
      await r.settle();
      press('Delete', {}, document.body);
      expect(r.dialog).toHaveBeenCalledTimes(1);
      expect(r.store.deleteSelected).toHaveBeenCalledTimes(1);
    });

    it('a second Delete waits for the first', async () => {
      const r = await render({ items: three(), ...READ });
      r.store.toggle('x');
      await r.settle();
      let answer!: (ids: string[]) => void;
      r.store.deleteSelected.mockImplementationOnce(
        () => new Promise<string[]>((resolve) => (answer = resolve)),
      );
      press('Delete', {}, document.body);
      press('Delete', {}, document.body);
      expect(r.store.deleteSelected).toHaveBeenCalledTimes(1);
      answer(['x']);
      await r.settle();
      expect(r.snack).toHaveBeenCalledTimes(1);
      press('Delete', {}, document.body);
      expect(r.store.deleteSelected).toHaveBeenCalledTimes(2);
    });

    it('the keyboard keeps its place as the bar comes, changes and goes', async () => {
      const r = await render({ items: three(), ...READ });
      document.body.append(r.harness.fixture.nativeElement as HTMLElement);
      r.store.selectAll.mockImplementationOnce(async () => {
        r.store.gathering.set(true);
        return 'done';
      });
      r.q('album-menu')!.focus();
      await r.click('album-menu');
      await r.click('album-select-all');
      expect(document.activeElement).toBe(r.q('selection-stop'));
      r.store.gathering.set(false);
      r.store.selected.set(new Set(['x', 'y', 'z']));
      await r.settle();
      expect(document.activeElement).toBe(r.q('selection-clear'));
      await r.click('selection-clear');
      expect(focused()).toBe('x');
    });

    it('a bar that comes while the focus is elsewhere does not take it', async () => {
      const r = await entered();
      r.store.gathering.set(true);
      await r.settle();
      expect(focused()).toBe('x');
      (document.activeElement as HTMLElement).blur();
      r.store.gathering.set(false);
      await r.settle();
      expect(document.activeElement).toBe(document.body);
    });

    it('leaving the album stops gathering', async () => {
      const r = await render({ items: three(), ...READ });
      r.harness.fixture.destroy();
      expect(r.store.stopGathering).toHaveBeenCalledTimes(1);
    });

    it('Esc stops gathering, then clears; the open photo has the keys to itself', async () => {
      const r = await render({ items: three(), ...READ });
      r.store.toggle('x');
      r.store.gathering.set(true);
      press('Escape', {}, document.body);
      expect(r.store.stopGathering).toHaveBeenCalledTimes(1);
      expect(r.store.clearSelection).not.toHaveBeenCalled();
      r.store.gathering.set(false);
      await r.harness.navigateByUrl('/albums/a/photos/x');
      await r.settle();
      press('Escape', {}, document.body);
      press('Delete', {}, document.body);
      expect(r.store.clearSelection).not.toHaveBeenCalled();
      expect(r.store.deleteSelected).not.toHaveBeenCalled();
      await r.harness.navigateByUrl('/albums/a');
      await r.settle();
      press('Escape', {}, document.body);
      expect(r.store.clearSelection).toHaveBeenCalledTimes(1);
    });
  });

  it('templates have no literal text', () => {
    expect(literalText(`${FEATURE}/album.page.html`)).toBe('');
    expect(literalText(`${UI}/confirm-album-delete.dialog.html`)).toBe('');
    expect(literalText(`${UI}/share-private.dialog.html`)).toBe('');
  });
});
