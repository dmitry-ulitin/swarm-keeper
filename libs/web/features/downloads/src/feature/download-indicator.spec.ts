import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter } from '@angular/router';
import type { Export } from '../data-access';
import { AppearanceService, DownloadHub, provideWebCore } from '@swarm-keeper/web-core';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExportQueue } from '../data-access';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { exported } from '../data-access/testing';
import { DownloadIndicator, NOTE_MS } from './download-indicator';
import { DownloadDialog } from './download.dialog';
import { UI, fileLoader, literalText } from './testing';

async function render(o: { lang?: 'en' | 'ru'; dialogResult?: Export | undefined } = {}) {
  TestBed.resetTestingModule();
  const current = signal<Export | null>(null);
  const queue = {
    current,
    track: vi.fn((e: Export) => current.set(e)),
    cancel: vi.fn(async () => current.set(null)),
    dismiss: vi.fn(() => current.set(null)),
  };
  const open = vi.fn(() => ({
    afterClosed: () => of('dialogResult' in o ? o.dialogResult : exported('e1')),
  }));
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
      fileLoader,
      { provide: ExportQueue, useValue: queue },
      { provide: MatDialog, useValue: { open } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const fixture = TestBed.createComponent(DownloadIndicator);
  await fixture.whenStable();
  const hub = TestBed.inject(DownloadHub);
  const step = async (e: Export | null) => {
    current.set(e);
    TestBed.tick();
    await fixture.whenStable();
    TestBed.tick();
  };
  const snack = () => document.querySelector<HTMLElement>('[data-test="export-snack"]');
  return { fixture, hub, queue, open, step, snack };
}

describe('DownloadIndicator', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.querySelectorAll('.cdk-overlay-container').forEach((n) => (n.innerHTML = ''));
  });

  it('asks Originals or JPEG for each request, then tracks the export', async () => {
    const { hub, open, queue } = await render();
    hub.request({ assetIds: ['a'] });
    await Promise.resolve();
    expect(open).toHaveBeenCalledWith(
      DownloadDialog,
      expect.objectContaining({ data: { target: { assetIds: ['a'] } } }),
    );
    expect(queue.track).toHaveBeenCalledWith(exported('e1'));
  });

  it('tracks nothing when the dialog is closed', async () => {
    const { hub, queue } = await render({ dialogResult: undefined });
    hub.request({ albumId: 'x' });
    await Promise.resolve();
    expect(queue.track).not.toHaveBeenCalled();
  });

  it('shows waiting, then progress, then ready with the notes', async () => {
    const { step, snack } = await render();
    await step(exported('e1'));
    expect(snack()?.textContent).toContain('Waiting in line…');
    expect(snack()?.querySelector('[data-test="export-snack-cancel"]')).not.toBeNull();

    await step(exported('e1', { status: 'building', done: 37, total: 120 }));
    expect(snack()?.textContent).toContain('Preparing the archive… 37 of 120');

    await step(exported('e1', { status: 'ready', skipped: 2, keptOriginal: 1 }));
    expect(snack()?.textContent).toContain('Archive ready');
    expect(snack()?.textContent).toContain('2 files no longer available');
    expect(snack()?.textContent).toContain('1 file kept as original');
    expect(snack()?.querySelector('[data-test="export-snack-cancel"]')).toBeNull();
    expect(snack()?.querySelector('[data-test="export-snack-open"]')).not.toBeNull();
  });

  it('yields to another snack-bar until the export changes state', async () => {
    const { step, snack } = await render();
    await step(exported('e1', { status: 'building', done: 1, total: 4 }));
    expect(snack()).not.toBeNull();
    // Another page says "Moved to trash · Undo": that note must not be pushed out by progress.
    TestBed.inject(MatSnackBar).open('Moved to trash', 'Undo');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(snack()).toBeNull();
    await step(exported('e1', { status: 'building', done: 2, total: 4 }));
    expect(snack()).toBeNull();
    expect(document.body.textContent).toContain('Moved to trash');
    await step(exported('e1', { status: 'ready', done: 4, total: 4 }));
    expect(snack()?.textContent).toContain('Archive ready');
  });

  it('Cancel cancels the export', async () => {
    const { step, snack, queue } = await render();
    await step(exported('e1', { status: 'building', done: 1 }));
    snack()!.querySelector<HTMLElement>('[data-test="export-snack-cancel"]')!.click();
    expect(queue.cancel).toHaveBeenCalledWith('e1');
  });

  it('a finished note goes away by itself', async () => {
    const { queue } = await render();
    vi.useFakeTimers();
    queue.current.set(exported('e1', { status: 'failed', error: 'STORAGE_FAILED' }));
    TestBed.tick();
    vi.advanceTimersByTime(NOTE_MS - 1);
    expect(queue.dismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(queue.dismiss).toHaveBeenCalledWith('e1');
  });

  it('says it in Russian', async () => {
    const { step, snack } = await render({ lang: 'ru' });
    await step(exported('e1', { status: 'building', done: 3, total: 5 }));
    expect(snack()?.textContent).toContain('Готовим архив… 3 из 5');
  });

  it('holds no literal text', () => {
    expect(literalText(`${UI}/export-snack.html`)).toBe('');
  });
});
