import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { exported } from '../data-access/testing';
import { ArchiveDialog } from './archive.dialog';
import { FEATURE, fileLoader, literalText } from './testing';

async function render(kind: 'mine' | 'family', lang: 'en' | 'ru' = 'en', personal?: boolean) {
  TestBed.resetTestingModule();
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      fileLoader,
      { provide: MAT_DIALOG_DATA, useValue: { kind, personal } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ArchiveDialog);
  const settle = async () => {
    for (let k = 0; k < 3; k++) {
      TestBed.tick();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const hook = (name: string) => el.querySelector<HTMLElement>(`[data-test="${name}"]`);
  const start = () => hook('archive-start') as HTMLButtonElement;
  const text = () => el.textContent!.replace(/\s+/g, ' ');
  const estimate = http.expectOne({ method: 'POST', url: `/api/v1/exports/${kind}/estimate` });
  return { http, close, settle, hook, start, text, estimate };
}

const refusal = (code: string) =>
  [
    { code, params: {} },
    { status: code === 'EXPORT_BUSY' ? 429 : 422, statusText: 'No' },
  ] as const;

describe('ArchiveDialog', () => {
  it('shows files, size and parts, then starts and closes with the export', async () => {
    const { http, close, settle, start, text, hook, estimate } = await render('mine');
    expect(text()).toContain('Counting…');
    expect(start().disabled).toBe(true);
    estimate.flush({ items: 1204, bytes: 25_000_000_000, parts: 3 });
    await settle();
    expect(text()).toContain('1,204 files · 25 GB · 3 parts');
    expect(text()).toContain("We'll email you when it is ready.");
    expect(hook('archive-family-note')).toBeNull();
    start().click();
    const made = exported('m', { kind: 'mine' });
    http.expectOne({ method: 'POST', url: '/api/v1/exports/mine' }).flush(made);
    await settle();
    expect(close).toHaveBeenCalledWith(made);
  });

  it.each([
    ['family', 'All the photos, videos and documents in this archive'],
    ['mine', 'All your photos, videos and documents, with'],
  ] as const)(
    'in a personal archive says nothing of family or private (%s)',
    async (kind, said) => {
      const { text, hook } = await render(kind, 'en', true);
      expect(text()).toContain('Archive');
      expect(text()).toContain(said);
      expect(text()).not.toMatch(/family|private/i);
      expect(hook('archive-family-note')).toBeNull();
    },
  );

  it("says the family archive leaves out other members' private files", async () => {
    const { hook, estimate, settle } = await render('family', 'ru');
    estimate.flush({ items: 5, bytes: 10, parts: 1 });
    await settle();
    expect(hook('archive-family-note')?.textContent).toContain(
      'Личные файлы других участников сюда не входят.',
    );
  });

  it('with nothing to download says so and cannot start', async () => {
    const { hook, start, settle, estimate } = await render('mine');
    estimate.flush(...refusal('EXPORT_EMPTY'));
    await settle();
    expect(hook('archive-error')?.textContent).toContain('There is nothing here to download.');
    expect(start().disabled).toBe(true);
  });

  it('says when an archive is already being prepared', async () => {
    const { http, close, hook, start, settle, estimate } = await render('mine');
    estimate.flush({ items: 5, bytes: 10, parts: 1 });
    await settle();
    start().click();
    http.expectOne('/api/v1/exports/mine').flush(...refusal('EXPORT_BUSY'));
    await settle();
    expect(hook('archive-error')?.textContent).toContain('An archive is already being prepared.');
    expect(close).not.toHaveBeenCalled();
  });

  it('tries the estimate again after a network error', async () => {
    const { http, hook, start, settle, estimate, text } = await render('mine');
    estimate.flush(null, { status: 502, statusText: 'Bad Gateway' });
    await settle();
    expect(hook('archive-error')?.textContent).toContain('Could not start. Try again.');
    expect(start().textContent).toContain('Try again');
    expect(start().disabled).toBe(false);
    start().click();
    await settle();
    expect(hook('archive-error')).toBeNull();
    http.expectOne('/api/v1/exports/mine/estimate').flush({ items: 5, bytes: 10, parts: 1 });
    await settle();
    expect(text()).toContain('5 files');
    expect(start().textContent).toContain('Prepare the archive');
  });

  it('tries to start again after a network error', async () => {
    const { http, close, start, settle, estimate } = await render('mine');
    estimate.flush({ items: 5, bytes: 10, parts: 1 });
    await settle();
    start().click();
    http.expectOne('/api/v1/exports/mine').flush(null, { status: 502, statusText: 'No' });
    await settle();
    expect(close).not.toHaveBeenCalled();
    start().click();
    const made = exported('m', { kind: 'mine' });
    http.expectOne('/api/v1/exports/mine').flush(made);
    await settle();
    expect(close).toHaveBeenCalledWith(made);
  });

  it('holds no literal text', () => {
    expect(literalText(`${FEATURE}/archive.dialog.html`)).toBe('');
  });
});
