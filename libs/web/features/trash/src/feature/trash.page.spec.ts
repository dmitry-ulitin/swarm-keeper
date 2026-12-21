import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter } from '@angular/router';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { TileSizeService, provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { type TrashItem, TrashApi, type TrashPage as Page, TrashStore } from '../data-access';
import { ConfirmPurgeDialog } from '../ui';
import { FEATURE, UI, fileLoader, literalText, trashed } from './testing';
import { TrashPage } from './trash.page';

const DAY_MS = 24 * 60 * 60 * 1000;
const MEMBER = ['asset:read', 'asset:create', 'asset:delete'];
const ADMIN = [...MEMBER, 'asset:manage', 'archive:purge-trash'];

const ITEMS = [
  trashed('a', '2026-12-15T12:00:00.000Z'),
  trashed('b', '2026-12-15T11:00:00.000Z'),
  trashed('c', '2026-12-02T12:00:00.000Z'),
];

async function render(
  o: {
    items?: TrashItem[];
    permissions?: string[];
    lang?: 'en' | 'ru';
    confirm?: boolean;
    nextCursor?: string;
  } = {},
) {
  TestBed.resetTestingModule();
  const page: Page = { items: o.items ?? ITEMS, nextCursor: null };
  const api = {
    page: vi.fn(async (cursor?: string | null) =>
      cursor ? { items: [], nextCursor: null } : { ...page, nextCursor: o.nextCursor ?? null },
    ),
    restore: vi.fn(async (ids: string[]) => ({ restored: ids, alreadyLive: [] as string[] })),
    purge: vi.fn(async (ids: string[]) => ({ purged: ids })),
    empty: vi.fn(async () => ({ purged: page.items.length })),
  };
  const dialog = vi.fn(() => ({ afterClosed: () => of(o.confirm ?? true) }));
  const snack = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('trash'),
      TrashStore,
      { provide: TrashApi, useValue: api },
      {
        provide: AuthService,
        useValue: {
          activeFamily: () => ({ id: 'f1', name: 'Ивановы', role: 'member' }),
          permissions: () => o.permissions ?? MEMBER,
        },
      },
      { provide: MatDialog, useValue: { open: dialog } },
      { provide: MatSnackBar, useValue: { open: snack } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const fixture = TestBed.createComponent(TrashPage);
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const q = (test: string) => el.querySelector<HTMLElement>(`[data-test="${test}"]`);
  const tile = (id: string) =>
    el.querySelector<HTMLElement>(`[data-test="trash-tile"][data-id="${id}"]`)!;
  return { el, q, tile, api, dialog, snack, settle, fixture };
}

describe('TrashPage', () => {
  it('groups tiles under the day they were deleted', async () => {
    const { el } = await render();
    const headings = Array.from(el.querySelectorAll('[data-test="trash-day"]')).map((h) =>
      h.textContent?.trim(),
    );
    expect(headings).toHaveLength(2);
    expect(headings[0]).toMatch(/^Deleted December 15/);
    expect(el.querySelectorAll('[data-test="trash-tile"]')).toHaveLength(3);
  });

  it('rows follow the tile size chosen on the photo pages', async () => {
    const { el, settle } = await render();
    const row = () => el.querySelector<HTMLElement>('.row')?.style.blockSize;
    expect(row()).toBe('200px');
    TestBed.inject(TileSizeService).set('large');
    await settle();
    expect(row()).toBe('300px');
    localStorage.clear();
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
      const { api } = await render({ nextCursor: 'next' });
      expect((watched[0] as HTMLElement).getAttribute('data-test')).toBe('trash-more');
      expect(api.page).toHaveBeenCalledWith('next');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('tiles show the days left', async () => {
    const expiresAt = new Date(Date.now() + 29.5 * DAY_MS).toISOString();
    const items = [trashed('a', new Date().toISOString(), { expiresAt })];
    const en = await render({ items });
    expect(en.q('trash-days-left')?.textContent?.trim()).toBe('29 days left');
    const ru = await render({ items, lang: 'ru' });
    expect(ru.q('trash-days-left')?.textContent?.trim()).toBe('Осталось 29 дней');
    const soon = new Date(Date.now() + 0.5 * DAY_MS).toISOString();
    const last = await render({
      items: [trashed('a', new Date().toISOString(), { expiresAt: soon })],
    });
    expect(last.q('trash-days-left')?.textContent?.trim()).toBe('Less than a day left');
  });

  it('Delete forever and Empty trash are hidden without archive:purge-trash', async () => {
    const member = await render();
    expect(member.q('trash-empty')).toBeNull();
    member.tile('a').click();
    await member.settle();
    expect(member.q('trash-restore')).not.toBeNull();
    expect(member.q('trash-purge')).toBeNull();
    const admin = await render({ permissions: ADMIN });
    expect(admin.q('trash-empty')).not.toBeNull();
    admin.tile('a').click();
    await admin.settle();
    expect(admin.q('trash-purge')).not.toBeNull();
  });

  it('Restore brings the selection back and says so', async () => {
    const { q, tile, api, snack, settle, el } = await render();
    tile('a').click();
    tile('c').click();
    await settle();
    q('trash-restore')!.click();
    await settle();
    expect(api.restore).toHaveBeenCalledWith(['a', 'c']);
    expect(snack).toHaveBeenCalledWith('2 items restored', undefined, { duration: 5000 });
    expect(el.querySelectorAll('[data-test="trash-tile"]')).toHaveLength(1);
  });

  it('Delete forever asks for confirmation naming the count', async () => {
    const admin = await render({ permissions: ADMIN });
    admin.tile('a').click();
    admin.tile('b').click();
    await admin.settle();
    admin.q('trash-purge')!.click();
    await admin.settle();
    expect(admin.dialog).toHaveBeenCalledWith(ConfirmPurgeDialog, {
      data: { count: 2, all: false },
    });
    expect(admin.api.purge).toHaveBeenCalledWith(['a', 'b']);
    expect(admin.snack).toHaveBeenCalledWith('2 items deleted forever', undefined, {
      duration: 5000,
    });
    // Cancelled: nothing happens.
    const cancelled = await render({ permissions: ADMIN, confirm: false });
    cancelled.q('trash-empty')!.click();
    await cancelled.settle();
    expect(cancelled.dialog).toHaveBeenCalledWith(ConfirmPurgeDialog, {
      data: { count: 3, all: true },
    });
    expect(cancelled.api.empty).not.toHaveBeenCalled();
  });

  it('the confirmation dialog names the count and is a danger action', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideWebCore(),
        fileLoader,
        provideTranslocoScope('trash'),
        { provide: MAT_DIALOG_DATA, useValue: { count: 2, all: false } },
      ],
    });
    TestBed.inject(AppearanceService).setLang('ru');
    const fixture = TestBed.createComponent(ConfirmPurgeDialog);
    for (let i = 0; i < 3; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
    }
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Удалить 2 объекта навсегда?');
    const confirm = el.querySelector('[data-test="trash-confirm"]')!;
    expect(confirm.textContent?.trim()).toBe('Удалить навсегда');
    expect(confirm.classList.contains('danger')).toBe(true);
  });

  it('an empty trash explains the 30 days', async () => {
    const { q } = await render({ items: [], permissions: ADMIN });
    expect(q('trash-empty-state')?.textContent).toContain('30 days');
    expect(q('trash-empty')).toBeNull();
  });

  it('tiles do not open the viewer', async () => {
    const { el, tile, settle } = await render();
    expect(el.querySelector('a[href*="/photos/"]')).toBeNull();
    const a = tile('a');
    a.click();
    await settle();
    expect(a.querySelector('sk-photo-tile')?.getAttribute('aria-selected')).toBe('true');
    a.click();
    await settle();
    expect(a.querySelector('sk-photo-tile')?.getAttribute('aria-selected')).toBe('false');
  });

  it('has no literal text in its templates', () => {
    expect(literalText(`${FEATURE}/trash.page.html`)).toBe('');
    expect(literalText(`${UI}/confirm-purge.dialog.html`)).toBe('');
  });
});
