import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocumentSummary } from '../data-access';
import { ChooseDocumentsDialog } from './choose-documents.dialog';
import { FEATURE, UI, doc, fileLoader, literalText } from './testing';

async function render(items: DocumentSummary[], nextCursor: string | null = null) {
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      ...[provideWebCore(), provideHttpClientTesting(), provideIcons(), fileLoader],
      provideTranslocoScope('documents'),
      { provide: MAT_DIALOG_DATA, useValue: { except: 'one' } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ChooseDocumentsDialog);
  const el = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  const answer = async (query: string, list: DocumentSummary[], cursor: string | null = null) => {
    http
      .expectOne(`/api/v1/documents?joinable=true${query}`)
      .flush({ items: list, nextCursor: cursor });
    await settle();
  };
  TestBed.tick();
  await answer('', items, nextCursor);
  const q = <T extends HTMLElement = HTMLElement>(test: string) =>
    el.querySelector<T>(`[data-test="${test}"]`);
  const options = () => [...el.querySelectorAll<HTMLElement>('[data-test="choose-option"]')];
  return { el, q, options, http, answer, settle, close };
}
const picture = (id: string, change: Partial<DocumentSummary> = {}) =>
  doc(id, { mime: 'image/jpeg', pageCount: null, ...change });

describe('ChooseDocumentsDialog', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('chooses several documents', async () => {
    const list = [picture('one'), picture('a'), picture('b', { visibility: 'private' })];
    const { q, options, settle, close } = await render(list);
    // Not the document the pages are for.
    expect(options().map((option) => option.textContent?.trim())).toEqual([
      ...['Document a', 'Document b'],
    ]);
    const add = q<HTMLButtonElement>('choose-add')!;
    expect(add.disabled).toBe(true);
    options()[1]!.click();
    options()[0]!.click();
    await settle();
    expect(options().map((option) => option.getAttribute('aria-pressed'))).toEqual([
      ...['true', 'true'],
    ]);
    expect(add.textContent).toContain('Add 2 pages');
    add.click();
    // In the order they were chosen.
    expect(close).toHaveBeenCalledExactlyOnceWith([
      { id: 'b', visibility: 'private' },
      { id: 'a', visibility: 'family' },
    ]);
  });

  it('takes a choice back', async () => {
    const { q, options, settle } = await render([picture('a')]);
    options()[0]!.click();
    options()[0]!.click();
    await settle();
    expect(q<HTMLButtonElement>('choose-add')!.disabled).toBe(true);
  });

  it('searches, keeping what is chosen, and shows more', async () => {
    const { q, options, settle, answer, close } = await render([picture('a')], 'next');
    options()[0]!.click();
    q('choose-more')!.click();
    await answer('&cursor=next', [picture('b')]);
    expect(options()).toHaveLength(2);
    expect(q('choose-more')).toBeNull();
    const search = q<HTMLInputElement>('choose-search')!;
    search.value = ' back ';
    search.dispatchEvent(new Event('input'));
    await new Promise((resolve) => setTimeout(resolve, 350));
    await answer('&q=back', [picture('c')]);
    expect(options()).toHaveLength(1);
    options()[0]!.click();
    await settle();
    q('choose-add')!.click();
    expect(close.mock.lastCall![0]).toEqual([
      { id: 'a', visibility: 'family' },
      { id: 'c', visibility: 'family' },
    ]);
  });

  it('says that there is nothing to choose, or nothing found', async () => {
    const { q, answer } = await render([picture('one')]);
    expect(q('choose-empty')?.textContent).toContain('no other documents of one picture');
    const search = q<HTMLInputElement>('choose-search')!;
    search.value = 'x';
    search.dispatchEvent(new Event('input'));
    await new Promise((resolve) => setTimeout(resolve, 350));
    await answer('&q=x', []);
    expect(q('choose-empty')?.textContent).toContain('Nothing found');
  });

  it('can try again when the list did not come', async () => {
    const { q, http, settle, options, answer } = await render([picture('a')], 'next');
    q('choose-more')!.click();
    http
      .expectOne('/api/v1/documents?joinable=true&cursor=next')
      .flush(null, { status: 500, statusText: 'x' });
    await settle();
    expect(q('choose-error')).not.toBeNull();
    expect(options()).toHaveLength(1);
    q('choose-retry')!.click();
    await answer('&cursor=next', [picture('b')]);
    expect(options()).toHaveLength(2);
    expect(q('choose-error')).toBeNull();
  });

  it('has no literal text in its templates', () => {
    for (const path of [
      `${FEATURE}/choose-documents.dialog.html`,
      `${UI}/confirm-show-page.dialog.html`,
      `${UI}/add-pages.html`,
    ]) {
      expect(literalText(path)).toBe('');
    }
  });
});
