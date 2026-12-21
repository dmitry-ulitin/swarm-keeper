import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { AppearanceService, type DownloadTarget, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import { ExportsApi } from '../data-access';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { exported } from '../data-access/testing';
import { DownloadDialog } from './download.dialog';
import { FEATURE, fileLoader, literalText } from './testing';

const apiError = (status: number, code: string, params: object = {}) =>
  new HttpErrorResponse({ status, error: { code, params } });

async function render(
  o: {
    target?: DownloadTarget;
    estimate?: () => Promise<{ items: number; bytes: number }>;
    create?: () => Promise<unknown>;
    lang?: 'en' | 'ru';
  } = {},
) {
  TestBed.resetTestingModule();
  const api = {
    estimate: vi.fn(o.estimate ?? (async () => ({ items: 120, bytes: 1_400_000_000 }))),
    create: vi.fn(o.create ?? (async () => exported('e1'))),
  };
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      { provide: ExportsApi, useValue: api },
      { provide: MAT_DIALOG_DATA, useValue: { target: o.target ?? { assetIds: ['a', 'b'] } } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const fixture = TestBed.createComponent(DownloadDialog);
  await fixture.whenStable();
  fixture.detectChanges();
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const q = (hook: string) => el.querySelector<HTMLElement>(`[data-test="${hook}"]`);
  return { fixture, el, q, api, close };
}

describe('DownloadDialog', () => {
  it('shows the count and size from the estimate', async () => {
    const { el, q, api } = await render();
    expect(api.estimate).toHaveBeenCalledWith({ assetIds: ['a', 'b'] });
    expect(el.textContent).toContain('Download 120 items');
    expect(q('download-summary')?.textContent?.trim()).toBe('120 items · 1.4 GB');
  });

  it('says it is counting until the estimate comes', async () => {
    const { q } = await render({ estimate: () => new Promise(() => undefined) });
    expect(q('download-summary')?.textContent?.trim()).toBe('Counting…');
    expect(q('download-start')?.hasAttribute('disabled')).toBe(true);
  });

  it('defaults to Originals and creates a JPEG export when picked', async () => {
    const { fixture, q, api, close } = await render({ target: { albumId: 'x' } });
    const original = q('download-format-original')?.querySelector('input') as HTMLInputElement;
    expect(original.checked).toBe(true);
    (q('download-format-jpeg')?.querySelector('input') as HTMLInputElement).click();
    fixture.detectChanges();
    q('download-start')!.click();
    await fixture.whenStable();
    expect(api.create).toHaveBeenCalledWith({ albumId: 'x' }, 'jpeg');
    expect(close).toHaveBeenCalledWith(exported('e1'));
  });

  it('says EXPORT_TOO_LARGE with the limits and disables Download', async () => {
    const { q } = await render({
      estimate: async () => {
        throw apiError(422, 'EXPORT_TOO_LARGE', { maxItems: 5000, maxBytes: 53_687_091_200 });
      },
    });
    expect(q('download-error')?.textContent?.trim()).toBe(
      'Too much for one archive: at most 5,000 files and 53.7 GB. Select fewer.',
    );
    expect(q('download-start')?.hasAttribute('disabled')).toBe(true);
    expect(q('download-summary')).toBeNull();
  });

  it('says EXPORT_BUSY when the export cannot start, and stays open', async () => {
    const { fixture, q, close } = await render({
      create: async () => {
        throw apiError(429, 'EXPORT_BUSY', { maxActive: 3 });
      },
    });
    q('download-start')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(q('download-error')?.textContent?.trim()).toBe(
      'Three archives are already being prepared. Wait until one is ready.',
    );
    expect(close).not.toHaveBeenCalled();
  });

  it('counts in Russian plurals', async () => {
    for (const [items, text] of [
      [1, 'Скачать 1 файл'],
      [3, 'Скачать 3 файла'],
      [5, 'Скачать 5 файлов'],
    ] as const) {
      const { el } = await render({ lang: 'ru', estimate: async () => ({ items, bytes: 10 }) });
      expect(el.textContent).toContain(text);
    }
  });

  it('holds no literal text', () => {
    expect(literalText(`${FEATURE}/download.dialog.html`)).toBe('');
  });
});
