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
    personal?: boolean;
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
          personal: () => o.personal ?? false,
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
  it('in a personal archive a private item has no lock', async () => {
    const items = [{ ...ITEMS[0]!, visibility: 'private' as const }];
    const together = await render({ items });
    expect(together.q('tile-private')).not.toBeNull();
    const alone = await render({ items, personal: true });
    expect(alone.q('trash-tile')).not.toBeNull();
    expect(alone.q('tile-private')).toBeNull();
  });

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

  describe('ranges, whole days and the keyboard', () => {
    const press = (key: string, on: EventTarget = document.activeElement!, shiftKey = false) => {
      const event = new KeyboardEvent('keydown', {
        key,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      on.dispatchEvent(event);
      return event;
    };
    const selected = (el: HTMLElement) =>
      Array.from(el.querySelectorAll<HTMLElement>('[data-test="trash-tile"]'))
        .filter((t) => t.querySelector('sk-photo-tile')?.getAttribute('aria-selected') === 'true')
        .map((t) => t.dataset['id']);
    const rings = (el: HTMLElement) =>
      Array.from(el.querySelectorAll<HTMLElement>('[data-test="group-ring"]'));
    const check = (tile: HTMLElement) =>
      tile.querySelector<HTMLElement>('[data-test="tile-check"]')!;
    const focused = () =>
      document.activeElement?.closest<HTMLElement>('[data-test="trash-tile"]')?.dataset['id'];

    /** The page in the document, with the focus on its first photo. */
    async function entered(o: Parameters<typeof render>[0] = {}) {
      const page = await render(o);
      document.body.append(page.el);
      page.q('canvas')!.focus();
      await page.settle();
      return page;
    }

    it("a day's ring shows none, some and all; a day not loaded whole is never 'all'", async () => {
      const { el, tile, settle } = await render({ nextCursor: 'next' });
      const states = () => rings(el).map((ring) => ring.getAttribute('aria-pressed'));
      expect(states()).toEqual(['false', 'false']);
      expect(rings(el)[0]!.getAttribute('aria-label')).toMatch(/^Select December 15/);
      tile('a').click();
      tile('c').click();
      await settle();
      expect(states()).toEqual(['mixed', 'mixed']);
      rings(el)[0]!.click();
      await settle();
      expect(states()).toEqual(['true', 'mixed']);
      rings(el)[1]!.click();
      await settle();
      // The rest of the day turned out to be empty, and c was selected already.
      expect(selected(el)).toEqual(['a', 'b']);
    });

    it('the focus is on the rings: arrows move, Space and Enter toggle once', async () => {
      const { el, q, tile, settle } = await entered();
      expect(q('canvas')!.getAttribute('aria-label')).toBe('Photos');
      expect(document.activeElement).toBe(check(tile('a')));
      press('ArrowRight');
      await settle();
      expect(document.activeElement).toBe(check(tile('b')));
      expect(
        Array.from(q('canvas')!.querySelectorAll<HTMLElement>('button')).filter(
          (button) => button.tabIndex === 0,
        ),
      ).toEqual([rings(el)[0], check(tile('b'))]);
      for (const key of [' ', 'Enter']) {
        // The browser clicks a button for these keys, unless the page takes them.
        expect(press(key).defaultPrevented).toBe(false);
        (document.activeElement as HTMLElement).click();
        await settle();
        expect(selected(el)).toEqual(key === ' ' ? ['b'] : []);
      }
      press('ArrowRight', document.activeElement!, true);
      await settle();
      expect(selected(el)).toEqual(['b', 'c']);
      expect(focused()).toBe('c');
    });

    it('Shift+click selects to the tile, on the tile and on its ring', async () => {
      const { el, tile, settle } = await render();
      const shift = (on: HTMLElement) =>
        on.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }),
        );
      tile('a').click();
      shift(tile('c'));
      await settle();
      expect(selected(el)).toEqual(['a', 'b', 'c']);
      tile('b').click();
      check(tile('a')).click();
      await settle();
      expect(selected(el)).toEqual(['c']);
      tile('b').click();
      shift(check(tile('a')));
      await settle();
      expect(selected(el)).toEqual(['a', 'b', 'c']);
    });

    it('Delete deletes forever after its question, and only with archive:purge-trash', async () => {
      const member = await render();
      member.tile('a').click();
      press('Delete', document.body);
      await member.settle();
      expect(member.dialog).not.toHaveBeenCalled();
      const admin = await render({ permissions: ADMIN });
      press('Delete', document.body);
      await admin.settle();
      expect(admin.dialog).not.toHaveBeenCalled();
      admin.tile('a').click();
      press('Delete', document.body);
      await admin.settle();
      expect(admin.dialog).toHaveBeenCalledWith(ConfirmPurgeDialog, {
        data: { count: 1, all: false },
      });
      expect(admin.api.purge).toHaveBeenCalledWith(['a']);
      const declined = await render({ permissions: ADMIN, confirm: false });
      declined.tile('a').click();
      press('Backspace', document.body);
      await declined.settle();
      expect(declined.dialog).toHaveBeenCalledTimes(1);
      expect(declined.api.purge).not.toHaveBeenCalled();
    });

    it('Esc stops gathering first, then clears, and leaves the selection behind an open dialog', async () => {
      const { el, q, api, tile, settle } = await render({ nextCursor: 'next' });
      tile('a').click();
      api.page.mockImplementationOnce(() => new Promise<Page>(() => undefined));
      rings(el)[1]!.click();
      await settle();
      expect(q('trash-gathering')?.textContent?.trim()).toBe('Adding the rest…');
      expect(q('trash-restore')).toBeNull();
      press('Escape', document.body);
      await settle();
      expect(q('trash-gathering')).toBeNull();
      expect(selected(el)).toEqual(['a']);
      const overlay = document.createElement('div');
      overlay.className = 'cdk-overlay-container';
      overlay.innerHTML = '<div class="cdk-overlay-backdrop"></div>';
      document.body.append(overlay);
      press('Escape', document.body);
      overlay.remove();
      expect(q('trash-restore')).not.toBeNull();
      press('Escape', document.body);
      await settle();
      expect(selected(el)).toEqual([]);
    });

    it('Cancel gives the keyboard back to the photos', async () => {
      const { el, q, api, settle } = await render({ nextCursor: 'next' });
      document.body.append(el);
      api.page.mockImplementationOnce(() => new Promise<Page>(() => undefined));
      rings(el)[1]!.click();
      await settle();
      q('trash-stop')!.focus();
      q('trash-stop')!.click();
      await settle();
      expect(focused()).toBe('a');
    });

    it('leaving the trash reads no further and says nothing', async () => {
      const { el, api, snack, settle, fixture } = await render({ nextCursor: 'next' });
      let fail!: (error: Error) => void;
      api.page.mockImplementationOnce(() => new Promise<Page>((_, reject) => (fail = reject)));
      rings(el)[1]!.click();
      await settle();
      fixture.destroy();
      fail(new Error('offline'));
      await new Promise((resolve) => setTimeout(resolve));
      expect(snack).not.toHaveBeenCalled();
    });

    it('Cancel stops gathering, and a failure says so', async () => {
      const { el, q, api, snack, settle } = await render({ nextCursor: 'next' });
      api.page.mockImplementationOnce(() => new Promise<Page>(() => undefined));
      rings(el)[1]!.click();
      await settle();
      q('trash-stop')!.click();
      await settle();
      expect(q('trash-selection')).toBeNull();
      const failing = await render({ nextCursor: 'next' });
      failing.api.page.mockRejectedValueOnce(new Error('offline'));
      rings(failing.el)[1]!.click();
      await failing.settle();
      expect(snack).not.toHaveBeenCalled();
      expect(failing.snack).toHaveBeenCalledWith(
        'Could not load all the photos. The selection has not changed',
        undefined,
        { duration: 5000 },
      );
    });
  });

  it('has no literal text in its templates', () => {
    expect(literalText(`${FEATURE}/trash.page.html`)).toBe('');
    expect(literalText(`${UI}/confirm-purge.dialog.html`)).toBe('');
  });
});
