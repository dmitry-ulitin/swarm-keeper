import { TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it } from 'vitest';
import { type UploadRowView, UploadItem } from '../ui';
import { UI, fileLoader, literalText } from './testing';

const item = (change: Partial<UploadRowView> = {}): UploadRowView => ({
  name: 'IMG_1.jpg',
  size: 4_200_000,
  kind: 'photo',
  step: 'uploading',
  progress: 0.5,
  error: null,
  stillProcessing: false,
  convertible: false,
  ...change,
});

async function render(state: UploadRowView, lang: 'en' | 'ru' = 'en') {
  TestBed.configureTestingModule({
    providers: [provideWebCore(), provideIcons(), fileLoader, provideTranslocoScope('upload')],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const fixture = TestBed.createComponent(UploadItem);
  fixture.componentRef.setInput('item', state);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

describe('UploadItem', () => {
  it('shows each step with a word, not only a colour', async () => {
    expect((await render(item({ step: 'hashing' }))).textContent).toContain('Checking');
    TestBed.resetTestingModule();
    expect((await render(item({ step: 'duplicate' }))).textContent).toContain('Duplicate');
    TestBed.resetTestingModule();
    expect((await render(item({ step: 'done' }))).textContent).toContain('Done');
    TestBed.resetTestingModule();
    const failed = await render(item({ step: 'failed', error: 'network' }));
    expect(failed.querySelector('[data-test="retry"]')?.textContent).toContain('Retry');
  });

  it('describes errors in plain words without codes', async () => {
    const el = await render(item({ step: 'failed', error: 'network' }));
    expect(el.textContent).toContain('No connection to the server');
    expect(el.textContent).not.toMatch(/[A-Z_]{6,}/);
    TestBed.resetTestingModule();
    const ru = await render(item({ step: 'failed', error: 'damaged' }), 'ru');
    expect(ru.textContent).toMatch(/[а-я]/);
  });

  it('shows the duplicate state without error styling', async () => {
    const el = await render(item({ step: 'duplicate' }));
    const row = el.querySelector('[data-test="upload-item"]')!;
    expect(row.getAttribute('data-step')).toBe('duplicate');
    expect(el.querySelector('.danger')).toBeNull();
    expect(el.textContent).toContain('already in the archive');
  });

  it('offers Make a document for a document that is already a photo', async () => {
    const el = await render(item({ step: 'duplicate', kind: 'document', convertible: true }));
    expect(el.textContent).toContain('already in photos');
    expect(el.querySelector('[data-test="make-document"]')?.textContent).toContain(
      'Make a document',
    );
    TestBed.resetTestingModule();
    const plain = await render(item({ step: 'duplicate' }));
    expect(plain.querySelector('[data-test="make-document"]')).toBeNull();
  });

  it('shows how much of the file is through while uploading', async () => {
    const el = await render(item({ step: 'uploading', progress: 0.5, size: 4_200_000 }));
    expect(el.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('50');
    expect(el.textContent).toContain('2.1 MB of 4.2 MB');
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${UI}/upload-item.html`)).toBe('');
  });
});
