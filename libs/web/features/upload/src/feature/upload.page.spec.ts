import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { UploadQueue } from '../data-access';
import { FEATURE, fakeQueue, fileLoader, item, literalText } from './testing';
import { UploadPage } from './upload.page';

async function render(queue = fakeQueue(), lang: 'en' | 'ru' = 'en', personal = false) {
  const snack = vi.fn(() => ({ onAction: () => of<void>() }));
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('upload'),
      { provide: UploadQueue, useValue: queue },
      { provide: MatSnackBar, useValue: { open: snack } },
      { provide: AuthService, useValue: { personal: () => personal } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const fixture = TestBed.createComponent(UploadPage);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  return { el: fixture.nativeElement as HTMLElement, queue, fixture, snack };
}

const mixed = () =>
  fakeQueue(
    [
      item({ id: 'a', step: 'done' }),
      item({ id: 'b', step: 'done' }),
      item({ id: 'c', step: 'duplicate' }),
      item({ id: 'd', step: 'uploading' }),
      item({ id: 'e', step: 'failed', error: 'network' }),
    ],
    2,
  );

describe('UploadPage', () => {
  it('says how far a running batch is, in en and ru', async () => {
    const parts = (el: HTMLElement) =>
      Array.from(el.querySelectorAll('[data-test="upload-summary"] .part')).map((p) =>
        p.textContent?.trim(),
      );
    const en = await render(mixed());
    expect(en.el.querySelector('[data-test="upload-summary"]')?.getAttribute('data-state')).toBe(
      'working',
    );
    expect(parts(en.el)).toEqual([
      'Uploading: 4 of 5…',
      '1 duplicate',
      '2 files skipped: not photos, videos or PDFs',
    ]);
    TestBed.resetTestingModule();
    const ru = await render(mixed(), 'ru');
    expect(parts(ru.el)).toEqual([
      'Загружаем: 4 из 5…',
      '1 дубликат',
      'пропущено 2 файла: не фото, видео или PDF',
    ]);
  });

  it('says a dropped archive must be unpacked, naming one or counting several', async () => {
    const parts = (el: HTMLElement) =>
      Array.from(el.querySelectorAll('[data-test="upload-summary"] .part')).map((p) =>
        p.textContent?.trim(),
      );
    const one = await render(fakeQueue([], 0, ['photos.rar']));
    expect(parts(one.el)).toContain('photos.rar is an archive: unpack it and drop the folder');
    TestBed.resetTestingModule();
    const ru = await render(fakeQueue([], 1, ['a.7z', 'b.rar']), 'ru');
    expect(parts(ru.el)).toEqual(
      expect.arrayContaining([
        'пропущен 1 файл: не фото, видео или PDF',
        'пропущено 2 архива: распакуйте их и перетащите папки',
      ]),
    );
  });

  it('names a ZIP that could not be opened', async () => {
    const parts = (el: HTMLElement) =>
      Array.from(el.querySelectorAll('[data-test="upload-summary"] .part')).map((p) =>
        p.textContent?.trim(),
      );
    const icon = (el: HTMLElement) =>
      el.querySelector('[data-test="upload-summary"] mat-icon')?.getAttribute('data-mat-icon-name');
    const alone = fakeQueue();
    alone.unopened.set(['photos.zip']);
    const en = await render(alone);
    expect(parts(en.el)).toEqual(['Done', "couldn't open photos.zip"]);
    expect(icon(en.el)).toBe('error');
    // No files, no empty list with a border of its own.
    expect(en.el.querySelector('.list')).toBeNull();
    TestBed.resetTestingModule();
    const beside = fakeQueue([item({ step: 'done' })]);
    beside.unopened.set(['a.zip', 'b.zip']);
    const ru = await render(beside, 'ru');
    expect(parts(ru.el)).toEqual(['Готово', 'загружено 1', 'не удалось открыть 2 архива']);
    expect(icon(ru.el)).toBe('error');
  });

  it('a finished run with new files offers Show to family until it is shared', async () => {
    const queue = fakeQueue([
      item({ id: 'a', step: 'done', assetId: 'asset-a' }),
      item({ id: 'b', step: 'duplicate' }),
    ]);
    const { el, fixture, snack } = await render(queue, 'ru');
    const button = () => el.querySelector('[data-test="upload-share"]') as HTMLElement | null;
    expect(button()?.textContent?.trim()).toBe('Показать семье');
    button()!.click();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    expect(queue.shareLastRun).toHaveBeenCalled();
    expect(snack).toHaveBeenCalledWith('1 объект теперь видит семья', 'Отменить', {
      duration: 8000,
    });
    await fixture.whenStable();
    expect(button()).toBeNull();
  });

  it('no Show to family in a personal archive', async () => {
    const queue = fakeQueue([item({ id: 'a', step: 'done', assetId: 'asset-a' })]);
    const { el } = await render(queue, 'en', true);
    expect(el.querySelector('[data-test="upload-summary"]')).not.toBeNull();
    expect(el.querySelector('[data-test="upload-share"]')).toBeNull();
  });

  it('no Show to family without new files', async () => {
    const { el } = await render(fakeQueue([item({ step: 'duplicate' })]));
    expect(el.querySelector('[data-test="upload-share"]')).toBeNull();
  });

  it('shows a clear result once the batch is finished, in en and ru', async () => {
    const finished = () =>
      fakeQueue(
        [
          item({ id: 'a', step: 'done' }),
          item({ id: 'b', step: 'done' }),
          item({ id: 'c', step: 'duplicate' }),
          item({ id: 'e', step: 'failed', error: 'network' }),
        ],
        2,
      );
    const parts = (el: HTMLElement) =>
      Array.from(el.querySelectorAll('[data-test="upload-summary"] .part')).map((p) =>
        p.textContent?.trim(),
      );
    const en = await render(finished());
    const summary = en.el.querySelector('[data-test="upload-summary"]')!;
    expect(summary.getAttribute('data-state')).toBe('finished');
    expect(summary.querySelector('mat-icon')).not.toBeNull();
    expect(parts(en.el)).toEqual([
      'Done',
      '2 uploaded',
      '1 duplicate',
      '1 failed',
      '2 files skipped: not photos, videos or PDFs',
    ]);
    TestBed.resetTestingModule();
    const ru = await render(finished(), 'ru');
    expect(parts(ru.el)).toEqual([
      'Готово',
      'загружено 2',
      '1 дубликат',
      '1 с ошибкой',
      'пропущено 2 файла: не фото, видео или PDF',
    ]);
  });

  it('collapses finished rows into one', async () => {
    const { el } = await render(mixed());
    const rows = Array.from(el.querySelectorAll('[data-test="upload-item"]'));
    expect(rows.map((r) => r.getAttribute('data-step'))).toEqual([
      'duplicate',
      'uploading',
      'failed',
    ]);
    expect(el.querySelector('[data-test="done-collapsed"]')?.textContent).toContain(
      'Done: 2 files',
    );
  });

  it('retries failed files', async () => {
    const { el, queue, fixture } = await render(mixed());
    (el.querySelector('[data-test="retry-failed"]') as HTMLElement).click();
    expect(queue.retryFailed).toHaveBeenCalled();
    (el.querySelector('[data-step="failed"] [data-test="retry"]') as HTMLElement).click();
    await fixture.whenStable();
    expect(queue.retry).toHaveBeenCalledWith('e');
  });

  it('adds chosen files and folders to the queue', async () => {
    const { el, queue } = await render();
    const files = el.querySelector('[data-test="files-input"]') as HTMLInputElement;
    const folder = el.querySelector('[data-test="folder-input"]') as HTMLInputElement;
    expect(files.multiple).toBe(true);
    expect(files.accept).toBe('image/*,video/*,application/pdf,.zip');
    expect(folder.hasAttribute('webkitdirectory')).toBe(true);
    const picked = [new File(['x'], 'a.jpg', { type: 'image/jpeg' })];
    Object.defineProperty(files, 'files', { value: picked });
    files.dispatchEvent(new Event('change'));
    expect(queue.add).toHaveBeenCalledWith(picked);
  });

  it('shows no summary while the queue is empty', async () => {
    const { el } = await render();
    expect(el.querySelector('[data-test="upload-summary"]')).toBeNull();
    expect(el.querySelector('[data-test="drop-zone"]')).not.toBeNull();
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/upload.page.html`)).toBe('');
  });
});
