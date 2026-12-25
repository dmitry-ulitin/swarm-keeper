import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, provideRouter } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { Subject, firstValueFrom } from 'rxjs';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { ActionSnackBar, provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it, vi } from 'vitest';
import { UploadQueue } from '../data-access';
import { fakeQueue, fileLoader, item } from './testing';
import { FINISHED_MS, UploadIndicator } from './upload-indicator';

@Component({ template: '' })
class Blank {}

async function render(
  queue: ReturnType<typeof fakeQueue>,
  lang: 'en' | 'ru' = 'en',
  personal = false,
) {
  const action = new Subject<void>();
  const snack = { open: vi.fn(() => ({ onAction: () => action })) };
  const choice = new Subject<number>();
  const actions = { open: vi.fn(() => choice) };
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([
        { path: '', component: Blank },
        { path: 'upload', component: Blank },
        { path: 'documents', component: Blank },
      ]),
      provideIcons(),
      fileLoader,
      { provide: UploadQueue, useValue: queue },
      { provide: MatSnackBar, useValue: snack },
      { provide: ActionSnackBar, useValue: actions },
      { provide: AuthService, useValue: { personal: () => personal } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const fixture = TestBed.createComponent(UploadIndicator);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  return { el: fixture.nativeElement as HTMLElement, fixture, snack, action, actions, choice };
}

const running = () =>
  fakeQueue([
    item({ id: 'a', step: 'uploading' }),
    item({ id: 'b', step: 'verifying' }),
    item({ id: 'c', step: 'duplicate' }),
  ]);

describe('UploadIndicator', () => {
  it('is hidden when idle and links to /upload with the active count while uploading', async () => {
    const queue = fakeQueue([item({ step: 'done' })]);
    const { el, fixture } = await render(queue);
    expect(el.querySelector('[data-test="upload-indicator"]')).toBeNull();
    queue.items.set([
      item({ step: 'uploading' }),
      item({ step: 'waiting' }),
      item({ step: 'done' }),
    ]);
    queue.progress.set(0.4);
    await fixture.whenStable();
    const link = el.querySelector('[data-test="upload-indicator"]')!;
    expect(link.getAttribute('href')).toBe('/upload');
    expect(link.textContent?.trim()).toBe('2');
    expect(link.getAttribute('aria-label')).toBe('Uploading 2 files, 40%');
  });

  it('announces a finished run, links to the timeline and shows a check for a while', async () => {
    const queue = running();
    const { el, fixture, snack, action } = await render(queue);
    expect(snack.open).not.toHaveBeenCalled();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    queue.items.update((items) =>
      items.map((i) => (i.step === 'duplicate' ? i : { ...i, step: 'done' })),
    );
    await fixture.whenStable();
    expect(snack.open).toHaveBeenCalledTimes(1);
    expect(snack.open).toHaveBeenCalledWith(
      '2 files uploaded · 1 was already in the archive',
      'Show',
      { duration: 6000 },
    );
    action.next();
    expect(navigate).toHaveBeenCalledWith('/');
    expect(el.querySelector('[data-test="upload-finished"]')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, FINISHED_MS + 100));
    await fixture.whenStable();
    expect(el.querySelector('[data-test="upload-finished"]')).toBeNull();
  }, 10_000);

  it('does not announce a run again after a broken ZIP', async () => {
    const queue = running();
    const { snack, fixture } = await render(queue);
    queue.items.update((items) => items.map((i) => ({ ...i, step: 'done' as const })));
    await fixture.whenStable();
    expect(snack.open).toHaveBeenCalledTimes(1);
    queue.reading.set(true);
    await fixture.whenStable();
    queue.reading.set(false);
    await fixture.whenStable();
    expect(snack.open).toHaveBeenCalledTimes(1);
  });

  it('shows a run of documents in Documents', async () => {
    const queue = fakeQueue([item({ id: 'a', kind: 'document', step: 'uploading' })]);
    const { snack, action, fixture } = await render(queue);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    queue.shared.set(true);
    queue.items.update((items) => items.map((i) => ({ ...i, step: 'done' as const })));
    await fixture.whenStable();
    expect(snack.open).toHaveBeenCalledWith('1 file uploaded', 'Show', { duration: 6000 });
    action.next();
    expect(navigate).toHaveBeenCalledWith('/documents');
  });

  it('points at /upload when documents turned out to be the caller’s photos', async () => {
    const queue = fakeQueue([item({ id: 'a', kind: 'document', step: 'uploading' })]);
    const { el, snack, action, fixture } = await render(queue);
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    queue.items.update((items) =>
      items.map((i) => ({ ...i, step: 'duplicate' as const, convertible: true, assetId: 'p' })),
    );
    await fixture.whenStable();
    expect(snack.open).toHaveBeenCalledWith(
      '1 is in your photos: make it a document?',
      'Details',
      {},
    );
    action.next();
    expect(navigate).toHaveBeenCalledWith('/upload');
    navigate.mockRestore();
    const mark = el.querySelector('[data-test="upload-convert"]');
    expect(mark?.getAttribute('href')).toBe('/upload');
    await router.navigateByUrl('/upload');
    await fixture.whenStable();
    expect(el.querySelector('[data-test="upload-convert"]')).toBeNull();
  });

  it('keeps a failed run visible until /upload is opened', async () => {
    const queue = running();
    const { el, fixture, snack, action } = await render(queue);
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    queue.items.update((items) =>
      items.map((i) =>
        i.id === 'a' ? { ...i, step: 'done' } : i.id === 'b' ? { ...i, step: 'failed' } : i,
      ),
    );
    await fixture.whenStable();
    expect(snack.open).toHaveBeenCalledWith(
      '1 file uploaded · 1 was already in the archive · 1 failed',
      'Details',
      {},
    );
    action.next();
    expect(navigate).toHaveBeenCalledWith('/upload');
    navigate.mockRestore();
    await new Promise((resolve) => setTimeout(resolve, FINISHED_MS + 100));
    await fixture.whenStable();
    const failed = el.querySelector('[data-test="upload-failed"]');
    expect(failed?.getAttribute('href')).toBe('/upload');
    await router.navigateByUrl('/upload');
    await fixture.whenStable();
    expect(el.querySelector('[data-test="upload-failed"]')).toBeNull();
  }, 10_000);

  it('says nothing new when every file was already in the archive, in Russian too', async () => {
    const queue = fakeQueue([
      item({ id: 'a', step: 'hashing' }),
      item({ id: 'b', step: 'duplicate' }),
    ]);
    const { fixture, snack } = await render(queue, 'ru');
    queue.items.update((items) => items.map((i) => ({ ...i, step: 'duplicate' })));
    await fixture.whenStable();
    expect(snack.open).toHaveBeenCalledWith('Ничего нового · 2 уже были в архиве', 'Показать', {
      duration: 6000,
    });
  });

  it('offers Show to family for a run that uploaded new files, and Undo makes them private', async () => {
    const queue = fakeQueue([
      item({ id: 'a', step: 'verifying' }),
      item({ id: 'b', step: 'duplicate' }),
    ]);
    const { fixture, snack, action } = await render(queue, 'ru');
    queue.items.update((items) =>
      items.map((i) => (i.id === 'a' ? { ...i, step: 'done', assetId: 'asset-a' } : i)),
    );
    await fixture.whenStable();
    expect(snack.open).toHaveBeenCalledWith(
      'Загружен 1 файл · 1 уже был в архиве',
      'Показать семье',
      { duration: 6000 },
    );
    action.next();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    expect(queue.shareLastRun).toHaveBeenCalled();
    expect(snack.open).toHaveBeenLastCalledWith('1 объект теперь видит семья', 'Отменить', {
      duration: 8000,
    });
    action.next();
    await new Promise((resolve) => setTimeout(resolve));
    expect(queue.unshare).toHaveBeenCalledWith(['asset-a']);
  });

  it('adds skipped files to the run’s message with the reason for the place', async () => {
    const queue = fakeQueue([
      item({ id: 'a', step: 'uploading' }),
      item({ id: 'b', step: 'uploading' }),
    ]);
    const { fixture, snack } = await render(queue);
    queue.shared.set(true);
    queue.runSkipped.set({ count: 1, place: 'media' });
    queue.items.update((items) => items.map((i) => ({ ...i, step: 'done' as const })));
    await fixture.whenStable();
    expect(snack.open).toHaveBeenLastCalledWith(
      '2 files uploaded · 1 file skipped: not photos, videos or PDFs',
      'Show',
      { duration: 6000 },
    );
  });

  it('names the Documents reason for files skipped there, in Russian too', async () => {
    const queue = fakeQueue([item({ id: 'a', kind: 'document', step: 'uploading' })]);
    const { fixture, snack } = await render(queue, 'ru');
    queue.shared.set(true);
    queue.runSkipped.set({ count: 2, place: 'documents' });
    queue.items.update((items) => items.map((i) => ({ ...i, step: 'done' as const })));
    await fixture.whenStable();
    expect(snack.open).toHaveBeenLastCalledWith(
      'Загружен 1 файл · 2 файла пропущено: не PDF и не изображения',
      'Показать',
      { duration: 6000 },
    );
  });

  it('says at once when nothing in a drop could go', async () => {
    const queue = fakeQueue();
    const { snack } = await render(queue);
    // The header's own labels load the language in the app; nothing on an idle indicator does.
    await firstValueFrom(TestBed.inject(TranslocoService).load('en'));
    queue.skippedAlone.next({ count: 2, place: 'media', unopened: [], archives: [] });
    expect(snack.open).toHaveBeenCalledWith(
      '2 files skipped: not photos, videos or PDFs',
      undefined,
      { duration: 6000 },
    );
  });

  it('says which ZIP could not be opened', async () => {
    const queue = fakeQueue([item({ id: 'a', step: 'uploading' })]);
    const { el, fixture, snack, action } = await render(queue);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    queue.unopened.set(['photos.zip']);
    queue.items.update((items) => items.map((i) => ({ ...i, step: 'done' as const })));
    await fixture.whenStable();
    expect(snack.open).toHaveBeenLastCalledWith(
      "1 file uploaded · Couldn't open photos.zip",
      'Details',
      {},
    );
    expect(el.querySelector('[data-test="upload-failed"]')).not.toBeNull();
    action.next();
    expect(navigate).toHaveBeenCalledWith('/upload');
    // Drops where nothing could go: said at once.
    queue.skippedAlone.next({ count: 0, place: 'media', unopened: ['photos.zip'], archives: [] });
    expect(snack.open).toHaveBeenLastCalledWith("Couldn't open photos.zip", undefined, {
      duration: 6000,
    });
    queue.skippedAlone.next({
      count: 2,
      place: 'media',
      unopened: ['a.zip', 'b.zip'],
      archives: [],
    });
    expect(snack.open).toHaveBeenLastCalledWith(
      "Couldn't open 2 ZIP files · 2 files skipped: not photos, videos or PDFs",
      undefined,
      { duration: 6000 },
    );
  });

  it('names an archive found inside a ZIP, which nobody unpacked', async () => {
    const queue = fakeQueue([item({ id: 'a', step: 'uploading' })]);
    const { fixture, snack } = await render(queue, 'ru');
    queue.runArchives.set(['inner.zip']);
    queue.items.update((items) => items.map((i) => ({ ...i, step: 'done' as const })));
    await fixture.whenStable();
    expect(snack.open).toHaveBeenLastCalledWith(
      'Загружен 1 файл · inner.zip — это архив: распакуйте его и перетащите папку',
      'Показать',
      { duration: 6000 },
    );
    queue.skippedAlone.next({
      count: 0,
      place: 'media',
      unopened: [],
      archives: ['a.zip', 'b.7z'],
    });
    expect(snack.open).toHaveBeenLastCalledWith(
      'Пропущено 2 архива: распакуйте их и перетащите папки',
      undefined,
      { duration: 6000 },
    );
  });

  it('offers Show to family and Details together', async () => {
    const queue = fakeQueue([
      item({ id: 'a', step: 'verifying' }),
      item({ id: 'b', kind: 'document', step: 'uploading' }),
    ]);
    const { fixture, snack, actions, choice } = await render(queue);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    queue.items.update((items) =>
      items.map((i) =>
        i.id === 'a'
          ? { ...i, step: 'done' as const, assetId: 'asset-a' }
          : { ...i, step: 'duplicate' as const, convertible: true, assetId: 'p' },
      ),
    );
    await fixture.whenStable();
    expect(snack.open).not.toHaveBeenCalled();
    expect(actions.open).toHaveBeenCalledWith(
      '1 file uploaded · 1 is in your photos: make it a document?',
      ['Show to family', 'Details'],
      { duration: 0 },
    );
    choice.next(1);
    expect(navigate).toHaveBeenCalledWith('/upload');
    choice.next(0);
    await new Promise((resolve) => setTimeout(resolve));
    expect(queue.shareLastRun).toHaveBeenCalled();
  });

  it('in a personal archive new files are shown where they are, not to a family', async () => {
    const queue = fakeQueue([item({ id: 'a', step: 'verifying' })]);
    const { fixture, snack, action } = await render(queue, 'en', true);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    queue.items.update((items) =>
      items.map((i) => ({ ...i, step: 'done' as const, assetId: 'asset-a' })),
    );
    await fixture.whenStable();
    expect(snack.open).toHaveBeenCalledWith('1 file uploaded', 'Show', { duration: 6000 });
    action.next();
    expect(navigate).toHaveBeenCalledWith('/');
    expect(queue.shareLastRun).not.toHaveBeenCalled();
  });

  it('in a personal archive a run with failures offers only its details', async () => {
    const queue = fakeQueue([
      item({ id: 'a', step: 'verifying' }),
      item({ id: 'b', step: 'uploading' }),
    ]);
    const { fixture, snack, actions, action } = await render(queue, 'en', true);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    queue.items.update((items) =>
      items.map((i) =>
        i.id === 'a'
          ? { ...i, step: 'done' as const, assetId: 'asset-a' }
          : { ...i, step: 'failed' as const, error: 'network' as const },
      ),
    );
    await fixture.whenStable();
    expect(actions.open).not.toHaveBeenCalled();
    expect(snack.open).toHaveBeenCalledWith(
      expect.stringContaining('1 file uploaded'),
      'Details',
      {},
    );
    action.next();
    expect(navigate).toHaveBeenCalledWith('/upload');
  });

  it('does not announce a run that had finished before it appeared', async () => {
    const { snack } = await render(fakeQueue([item({ step: 'done' })]));
    expect(snack.open).not.toHaveBeenCalled();
  });
});
