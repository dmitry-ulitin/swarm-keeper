import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import type { DocumentSummary } from '../data-access';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it } from 'vitest';
import { DocumentCard } from '../ui';
import { UI, doc, fileLoader, literalText } from './testing';

async function render(value: DocumentSummary, lang: 'en' | 'ru' = 'en') {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('documents'),
    ],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const fixture = TestBed.createComponent(DocumentCard);
  fixture.componentRef.setInput('doc', value);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

const icon = (el: HTMLElement) =>
  el.querySelector('.cover mat-icon')?.getAttribute('data-mat-icon-name') ?? '';

describe('DocumentCard', () => {
  it('links to the document and shows its first page when ready', async () => {
    const el = await render(doc('d1', { title: 'Паспорт Ивана' }));
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/documents/d1');
    expect(el.querySelector('img')?.getAttribute('src')).toBe('/api/v1/assets/d1/thumb?size=256');
    expect(el.textContent).toContain('Паспорт Ивана');
  });

  it('shows a format icon while there is no preview', async () => {
    expect(icon(await render(doc('p', { status: 'processing' })))).toContain('picture_as_pdf');
    expect(
      icon(await render(doc('i', { status: 'failed', mime: 'image/jpeg', pageCount: null }))),
    ).toContain('image');
  });

  it('captions tags, then people, as typed', async () => {
    const el = await render(
      doc('d', {
        tags: ['Паспорт', 'archive'],
        people: [{ id: 'p1', name: 'Иван Петрович' }],
      }),
    );
    expect(el.querySelector('[data-test="document-caption"]')?.textContent?.trim()).toBe(
      'Паспорт, archive · Иван Петрович',
    );
  });

  it('marks a private document with a labelled lock', async () => {
    const el = await render(doc('d', { visibility: 'private' }), 'ru');
    const lock = el.querySelector('[data-test="document-private"]');
    expect(lock?.getAttribute('aria-label')).toMatch(/[а-я]/);
    expect((await render(doc('f'))).querySelector('[data-test="document-private"]')).toBeNull();
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${UI}/document-card.html`)).toBe('');
  });
});
