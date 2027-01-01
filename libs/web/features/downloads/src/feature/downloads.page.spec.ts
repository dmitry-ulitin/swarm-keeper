import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import {
  AppearanceService,
  AuthService,
  provideWebCore,
  OPEN_DOWNLOAD,
} from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { EMPTY } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Export, POLL_MS } from '../data-access';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { exported } from '../data-access/testing';
import { DownloadsPage } from './downloads.page';
import { FEATURE, fileLoader, literalText } from './testing';

const LIST = '/api/v1/exports';

const ALL: Export[] = [
  exported('q', { status: 'queued', total: 3 }),
  exported('b', { status: 'building', done: 37, total: 120, format: 'jpeg' }),
  exported('r', {
    status: 'ready',
    kind: 'album',
    name: 'Summer at the lake.zip',
    done: 4,
    total: 4,
    size: 1_400_000_000,
    skipped: 2,
    keptOriginal: 1,
    readyAt: '2026-12-21T10:05:00.000Z',
    expiresAt: '2026-12-28T10:05:00.000Z',
  }),
  exported('f', { status: 'failed', error: 'STORAGE_FAILED' }),
  exported('c', { status: 'cancelled' }),
];

/** `fake`: fake timers from the start, so the page's own 2 s timer is one of them. */
async function render(
  o: {
    exports?: Export[];
    lang?: 'en' | 'ru';
    fake?: boolean;
    permissions?: string[];
    personal?: boolean;
    twoFactorRequired?: boolean;
    failed?: boolean;
  } = {},
) {
  TestBed.resetTestingModule();
  const open = vi.fn();
  const dialog = vi.fn(() => ({ afterClosed: () => EMPTY }));
  if (o.fake) vi.useFakeTimers();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      { provide: OPEN_DOWNLOAD, useValue: open },
      ...(o.personal ? [{ provide: MatDialog, useValue: { open: dialog } }] : []),
      provideTranslocoScope('downloads'),
      {
        provide: AuthService,
        useValue: {
          user: () => ({ id: 'u1' }),
          activeFamily: () => ({ id: 'f1' }),
          permissions: () => o.permissions ?? ['asset:read'],
          personal: () => o.personal ?? false,
          twoFactorRequired: () => o.twoFactorRequired ?? false,
        },
      },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(DownloadsPage);
  TestBed.tick();
  const first = http.expectOne(LIST);
  if (o.failed) first.flush(null, { status: 502, statusText: 'Bad Gateway' });
  else first.flush({ items: o.exports ?? ALL });
  /** Runs effects, timers due now and change detection; never waits for a pending request. */
  const settle = async () => {
    for (let k = 0; k < 3; k++) {
      TestBed.tick();
      if (o.fake) await vi.advanceTimersByTimeAsync(0);
      else await new Promise((resolve) => setTimeout(resolve));
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const rows = () => [...el.querySelectorAll<HTMLElement>('[data-test="export-row"]')];
  const text = (row: HTMLElement | undefined) => row?.textContent?.replace(/\s+/g, ' ').trim();
  const hook = (row: HTMLElement | undefined, name: string) =>
    row?.querySelector<HTMLElement>(`[data-test="${name}"]`) ?? null;
  return { el, http, rows, text, hook, settle, open, dialog };
}

describe('DownloadsPage', () => {
  afterEach(() => vi.useRealTimers());

  it('lists exports with their state, size and actions', async () => {
    const { rows, text, hook } = await render();
    const [queued, building, ready, failed, cancelled] = rows();
    expect(rows()).toHaveLength(5);

    expect(text(queued)).toContain('3 items · Originals');
    expect(text(queued)).toContain('Waiting in line');
    expect(hook(queued, 'export-cancel')).not.toBeNull();
    expect(hook(queued, 'export-download')).toBeNull();
    expect(hook(queued, 'export-delete')).toBeNull();

    expect(text(building)).toContain('120 items · JPEG');
    expect(text(building)).toContain('Preparing… 37 of 120');

    expect(text(ready)).toContain('Summer at the lake.zip');
    expect(text(ready)).toContain('1.4 GB');
    expect(text(ready)).toContain('Ready until Dec 28, 2026');
    expect(text(ready)).toContain('2 files no longer available');
    expect(text(ready)).toContain('1 file kept as original');
    expect(hook(ready, 'export-download')?.getAttribute('href')).toBe('/api/v1/exports/r/file');
    expect(hook(ready, 'export-delete')).not.toBeNull();
    expect(hook(ready, 'export-cancel')).toBeNull();

    expect(text(failed)).toContain('Could not be prepared');
    expect(hook(failed, 'export-delete')).not.toBeNull();
    expect(text(cancelled)).toContain('Cancelled');
    expect(hook(cancelled, 'export-delete')).not.toBeNull();
  });

  it('says it in Russian', async () => {
    const { rows, text } = await render({ lang: 'ru' });
    expect(text(rows()[1])).toContain('120 файлов · JPEG');
    expect(text(rows()[2])).toContain('Хранится до');
  });

  it('is empty with a hint', async () => {
    const { el, rows } = await render({ exports: [] });
    expect(rows()).toHaveLength(0);
    expect(el.querySelector('[data-test="downloads-empty"]')?.textContent).toContain(
      'Select photos in the timeline',
    );
  });

  it('Delete removes a row; Cancel cancels', async () => {
    const { rows, hook, http, settle } = await render();
    hook(rows()[2], 'export-delete')!.click();
    http
      .expectOne({ method: 'DELETE', url: `${LIST}/r` })
      .flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    http.expectOne(LIST).flush({ items: ALL.filter((e) => e.id !== 'r') });
    await settle();
    expect(rows().map((r) => r.getAttribute('data-id'))).toEqual(['q', 'b', 'f', 'c']);

    hook(rows()[0], 'export-cancel')!.click();
    http
      .expectOne({ method: 'DELETE', url: `${LIST}/q` })
      .flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    http.expectOne(LIST).flush({ items: ALL.filter((e) => e.id !== 'r' && e.id !== 'q') });
    await settle();
    expect(rows()).toHaveLength(3);
  });

  it('refreshes building rows until they are ready', async () => {
    const { rows, text, http, settle } = await render({
      fake: true,
      exports: [exported('b', { status: 'building', done: 1, total: 4 })],
    });
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    TestBed.tick();
    http.expectNone(LIST);
    await vi.advanceTimersByTimeAsync(1);
    TestBed.tick();
    http
      .expectOne(LIST)
      .flush({ items: [exported('b', { status: 'building', done: 3, total: 4 })] });
    await settle();
    expect(text(rows()[0])).toContain('Preparing… 3 of 4');

    await vi.advanceTimersByTimeAsync(POLL_MS);
    TestBed.tick();
    http.expectOne(LIST).flush({
      items: [exported('b', { status: 'ready', size: 10, expiresAt: '2026-12-28T10:00:00.000Z' })],
    });
    await settle();
    expect(text(rows()[0])).toContain('Ready until');

    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    TestBed.tick();
    http.expectNone(LIST);
  });

  const archive = (change: Partial<Export>) =>
    exported('m', { kind: 'mine', name: 'my-archive-2026-12-22', total: 9, ...change });

  it('offers everything of mine to all, the family archive to those who may', async () => {
    const button = (el: HTMLElement, name: string) => el.querySelector(`[data-test="${name}"]`);
    const member = await render();
    expect(button(member.el, 'archive-mine')).not.toBeNull();
    expect(button(member.el, 'archive-family')).toBeNull();
    const owner = await render({ permissions: ['asset:read', 'archive:export'] });
    expect(button(owner.el, 'archive-family')).not.toBeNull();
  });

  describe('in a personal archive', () => {
    const OWNER = ['asset:read', 'archive:export'];

    it.each([
      ['the whole archive', OWNER, false, 'family'],
      ['with a password and no 2FA it asks for "mine"', OWNER, true, 'mine'],
      ['who may not export it asks for "mine"', ['asset:read'], false, 'mine'],
    ] as const)('one button: %s', async (_, permissions, twoFactorRequired, kind) => {
      const { el, dialog } = await render({
        personal: true,
        permissions: [...permissions],
        twoFactorRequired,
      });
      const button = (name: string) => el.querySelector<HTMLElement>(`[data-test="${name}"]`);
      expect(button('archive-mine')).toBeNull();
      expect(button('archive-family')).toBeNull();
      expect(button('archive-all')?.textContent?.trim()).toBe('Download archive');
      button('archive-all')!.click();
      expect(dialog).toHaveBeenCalledWith(expect.anything(), { data: { kind, personal: true } });
    });

    it('calls its archives just that, whichever kind they are', async () => {
      const { rows } = await render({
        personal: true,
        exports: [
          archive({ status: 'ready' }),
          { ...archive({ status: 'ready' }), id: 'f', kind: 'family' },
        ],
      });
      expect(rows().map((r) => r.querySelector('.name')?.textContent?.trim())).toEqual([
        'Archive',
        'Archive',
      ]);
    });
  });

  it('a ready archive has a download for each part, and none for the whole', async () => {
    const { rows, text, hook } = await render({
      exports: [
        archive({
          status: 'ready',
          size: 15_000_000_000,
          expiresAt: '2026-12-29T10:00:00.000Z',
          parts: [
            { number: 1, size: 10_000_000_000, status: 'ready' },
            { number: 2, size: 5_000_000_000, status: 'ready' },
          ],
        }),
      ],
    });
    const [row] = rows();
    expect(text(row)).toContain('My archive');
    expect(hook(row, 'export-download')).toBeNull();
    const parts = [...row!.querySelectorAll<HTMLAnchorElement>('[data-test="export-part"]')];
    expect(parts.map((a) => a.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
      expect.stringContaining('Part 1 · 10 GB'),
      expect.stringContaining('Part 2 · 5 GB'),
    ]);
    expect(parts[1]!.getAttribute('href')).toBe('/api/v1/exports/m/parts/2/file');
  });

  it('while an archive is built its finished parts can be taken, and it can be cancelled', async () => {
    const { rows, text, hook } = await render({
      exports: [
        archive({
          status: 'building',
          done: 4310,
          total: 12873,
          parts: [
            { number: 1, size: 10, status: 'ready' },
            { number: 2, size: null, status: 'building' },
          ],
        }),
      ],
    });
    const [row] = rows();
    expect(text(row)).toContain('Preparing… 4,310 of 12,873');
    expect(row!.querySelectorAll('[data-test="export-part"]')).toHaveLength(1);
    expect(hook(row, 'export-cancel')).not.toBeNull();
  });

  it('an archive that becomes ready does not start downloading by itself', async () => {
    const { http, settle, open } = await render({
      fake: true,
      exports: [archive({ status: 'building' })],
    });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    TestBed.tick();
    http.expectOne(LIST).flush({ items: [archive({ status: 'ready', size: 1 })] });
    await settle();
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps the list and goes on asking after a failed poll', async () => {
    const { rows, text, http, settle } = await render({
      fake: true,
      exports: [archive({ status: 'building', done: 1 })],
    });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    TestBed.tick();
    http.expectOne(LIST).flush(null, { status: 502, statusText: 'Bad Gateway' });
    await settle();
    expect(text(rows()[0])).toContain('Preparing… 1 of 9');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    TestBed.tick();
    http.expectOne(LIST).flush({ items: [archive({ status: 'building', done: 5 })] });
    await settle();
    expect(text(rows()[0])).toContain('Preparing… 5 of 9');
  });

  it('says when the list could not be loaded, and tries again', async () => {
    const { el, rows, http, settle } = await render({ failed: true });
    expect(el.querySelector('[data-test="downloads-empty"]')).toBeNull();
    expect(el.querySelector('[data-test="downloads-error"]')?.textContent).toContain(
      'Could not load your downloads.',
    );
    el.querySelector<HTMLElement>('[data-test="downloads-retry"]')!.click();
    TestBed.tick();
    http.expectOne(LIST).flush({ items: ALL });
    await settle();
    expect(rows()).toHaveLength(5);
    expect(el.querySelector('[data-test="downloads-error"]')).toBeNull();
  });

  it('holds no literal text', () => {
    expect(literalText(`${FEATURE}/downloads.page.html`)).toBe('');
  });
});
