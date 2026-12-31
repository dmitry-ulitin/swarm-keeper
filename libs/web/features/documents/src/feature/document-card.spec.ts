import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import type { DocumentSummary } from '../data-access';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it } from 'vitest';
import { DocumentCard } from '../ui';
import { UI, doc, fileLoader, literalText } from './testing';

async function render(value: DocumentSummary, lang: 'en' | 'ru' = 'en', locks?: boolean) {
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
  if (locks !== undefined) fixture.componentRef.setInput('locks', locks);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

const icon = (el: HTMLElement) =>
  el.querySelector('.cover mat-icon')?.getAttribute('data-mat-icon-name') ?? '';

describe('DocumentCard', () => {
  it('links to the document and shows its first page when ready', async () => {
    const el = await render(doc('d1', { title: 'Паспорт Ивана', pictureVersion: 3 }));
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/documents/d1');
    expect(el.querySelector('img')?.getAttribute('src')).toBe(
      '/api/v1/assets/d1/thumb?size=256&v=3',
    );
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

  it('shows the snippet with the matched words marked', async () => {
    const match = { page: 3, morePages: 2, text: 'выдан ОВД района', highlights: [[6, 9]] };
    const en = await render(doc('d', { match }));
    const snippet = en.querySelector('[data-test="document-snippet"]');
    expect([...snippet!.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['ОВД']);
    expect(snippet!.querySelector('q')?.textContent).toBe('выдан ОВД района');
    expect(snippet!.textContent).toContain('p. 3 and 2 more');
    const ru = await render(doc('d', { match }), 'ru');
    expect(ru.querySelector('[data-test="document-snippet"]')!.textContent).toContain(
      'стр. 3 и ещё 2',
    );
    const one = await render(doc('d', { match: { ...match, morePages: 0 } }));
    expect(one.querySelector('[data-test="document-snippet"]')!.textContent).toContain('p. 3');
    expect(one.querySelector('[data-test="document-snippet"]')!.textContent).not.toContain('more');
  });

  it('the PDF snippet opens the original at its page in a new tab', async () => {
    const match = { page: 3, morePages: 0, text: 'ОВД', highlights: [[0, 3]] };
    const el = await render(doc('d1', { match }));
    const link = el.querySelector<HTMLAnchorElement>('a[data-test="document-snippet"]')!;
    expect(link.getAttribute('href')).toBe('/api/v1/assets/d1/original?inline=1#page=3');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener');
    expect(link.getAttribute('aria-label')).toBe('Open the PDF at page 3');
    expect(el.querySelector('a[data-test="document-link"]')?.getAttribute('href')).toBe(
      '/documents/d1',
    );
    expect(el.querySelector('a a')).toBeNull();
  });

  it('an image document shows the snippet without a page, inside the card link', async () => {
    const match = { page: 1, morePages: 0, text: 'Справка', highlights: [[0, 7]] };
    const el = await render(doc('i', { mime: 'image/jpeg', pageCount: null, match }));
    const snippet = el.querySelector('[data-test="document-snippet"]')!;
    expect(snippet.tagName).not.toBe('A');
    expect(snippet.closest('a')?.getAttribute('href')).toBe('/documents/i');
    expect(snippet.textContent).not.toMatch(/p\. 1/);
    expect(snippet.querySelector('mark')?.textContent).toBe('Справка');
  });

  it('does not open a PDF that is not ready', async () => {
    const match = { page: 2, morePages: 0, text: 'ОВД', highlights: [[0, 3]] };
    for (const pdf of ['making', 'failed'] as const) {
      const el = await render(doc('d1', { match, pdf }));
      const snippet = el.querySelector('[data-test="document-snippet"]')!;
      expect(snippet.closest('a')?.getAttribute('href')).toBe('/documents/d1');
      expect(el.querySelectorAll('a')).toHaveLength(1);
    }
    const ready = await render(doc('d1', { match, pdf: 'ready' }));
    expect(ready.querySelectorAll('a')).toHaveLength(2);
  });

  it('without locks a private card shows its date alone, and nothing when it has none', async () => {
    const dated = await render(
      doc('d', { visibility: 'private', date: '1931-03-02' }),
      'en',
      false,
    );
    expect(dated.querySelector('[data-test="document-private"]')).toBeNull();
    expect(dated.querySelector('.meta')?.textContent).toContain('1931');
    const undated = await render(doc('d', { visibility: 'private', date: null }), 'en', false);
    expect(undated.querySelector('[data-test="document-title"]')).not.toBeNull();
    expect(undated.querySelector('.meta')).toBeNull();
  });

  it('no snippet without a match', async () => {
    expect((await render(doc('d'))).querySelector('[data-test="document-snippet"]')).toBeNull();
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${UI}/document-card.html`)).toBe('');
  });
});
