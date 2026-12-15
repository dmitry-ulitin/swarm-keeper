import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it } from 'vitest';
import { UploadQueue } from '../data-access';
import { FEATURE, fakeQueue, fileLoader, item, literalText } from './testing';
import { UploadPage } from './upload.page';

async function render(queue = fakeQueue(), lang: 'en' | 'ru' = 'en') {
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('upload'),
      { provide: UploadQueue, useValue: queue },
    ],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const fixture = TestBed.createComponent(UploadPage);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  return { el: fixture.nativeElement as HTMLElement, queue, fixture };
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
  it('summarises uploaded, duplicate and skipped counts with plurals in en and ru', async () => {
    const parts = (el: HTMLElement) =>
      Array.from(el.querySelectorAll('[data-test="upload-summary"] .part')).map((p) =>
        p.textContent?.trim(),
      );
    const en = await render(mixed());
    expect(parts(en.el)).toEqual([
      '2 of 5 uploaded',
      '1 duplicate',
      '2 files skipped: not photos or videos',
    ]);
    TestBed.resetTestingModule();
    const ru = await render(mixed(), 'ru');
    expect(parts(ru.el)).toEqual([
      'Загружено 2 из 5',
      '1 дубликат',
      'пропущено 2 файла: не фото и не видео',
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
