import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import {
  AppearanceService,
  AuthService,
  PictureChanges,
  PictureTurns,
  UploadHub,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { DocumentDetail } from '../data-access';
import { PersonInput, TagInput } from '../ui';
import { DocumentPage } from './document.page';
import { FEATURE, FakeTurns, doc, fileLoader, literalText } from './testing';

const detail = (change: Partial<DocumentDetail> = {}): DocumentDetail => ({
  ...doc('d1', {
    title: 'Паспорт Ивана',
    date: '1931-03-02',
    tags: ['Паспорт'],
    people: [{ id: 'p1', name: 'Иван' }],
  }),
  text: { status: null, pagesRead: null, pagesWithText: null },
  originalName: 'scan.pdf',
  size: 1234,
  canEdit: true,
  canChangeVisibility: true,
  canDelete: true,
  canMoveToPhotos: false,
  edits: null,
  pages: null,
  canArrange: false,
  ...change,
});

async function render(
  answer: DocumentDetail | 404 = detail(),
  lang: 'en' | 'ru' = 'en',
  personal = false,
) {
  TestBed.resetTestingModule();
  const action = new Subject<void>();
  const snack = { open: vi.fn(() => ({ onAction: () => action })) };
  const turns = new FakeTurns();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('documents'),
      { provide: MatSnackBar, useValue: snack },
      { provide: PictureTurns, useValue: turns },
      { provide: AuthService, useValue: { personal: () => personal } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const http = TestBed.inject(HttpTestingController);
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(DocumentPage);
  fixture.componentRef.setInput('id', 'd1');
  TestBed.tick();
  const req = http.expectOne('/api/v1/documents/d1');
  if (answer === 404) {
    req.flush({ code: 'DOCUMENT_NOT_FOUND', params: {} }, { status: 404, statusText: 'Not Found' });
  } else {
    req.flush(answer);
  }
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(test: string) =>
    el.querySelector<T>(`[data-test="${test}"]`);
  return { el, q, http, settle, fixture, snack, action, navigate, turns };
}

describe('DocumentPage', () => {
  it('shows the document read-only for someone who may not edit it', async () => {
    const { el, q } = await render(detail({ canEdit: false, canDelete: false, pictureVersion: 3 }));
    expect(q('doc-title')?.textContent).toContain('Паспорт Ивана');
    expect(el.textContent).toContain('March 2, 1931');
    expect(el.textContent).toContain('Иван');
    expect(q('doc-edit')).toBeNull();
    expect(q('doc-delete')).toBeNull();
    expect(q<HTMLImageElement>('doc-preview')?.getAttribute('src')).toBe(
      '/api/v1/assets/d1/preview?v=3',
    );
  });

  it('shows a note instead of the page while the preview is being made or could not be made', async () => {
    const making = await render(detail({ status: 'processing' }));
    expect(making.q('doc-preview')).toBeNull();
    expect(making.el.textContent).toContain('Making a preview');
    const failed = await render(detail({ status: 'failed' }));
    expect(failed.q('doc-preview')).toBeNull();
    expect(failed.el.textContent).toContain('No preview for this file');
    expect(failed.q('doc-download')).not.toBeNull();
  });

  it('in a personal archive says nothing of who sees it', async () => {
    const together = await render();
    expect(together.q('doc-who-sees')?.textContent).toContain('family');
    for (const visibility of ['private', 'family'] as const) {
      const { el, q } = await render(detail({ visibility }), 'en', true);
      expect(q('doc-delete')).not.toBeNull();
      expect(q('doc-who-sees')).toBeNull();
      expect(el.textContent).not.toMatch(/who sees|family|private/i);
      expect(q('doc-share')).toBeNull();
      expect(q('doc-make-private')).toBeNull();
    }
  });

  it('in a personal archive a missing document may only have been deleted', async () => {
    const { q } = await render(404, 'en', true);
    expect(q('doc-not-found')?.textContent).toContain('It may have been deleted.');
    expect(q('doc-not-found')?.textContent).not.toContain('private');
  });

  it('tells the text state', async () => {
    const text = async (
      t: DocumentDetail['text'],
      change: Partial<DocumentDetail> = {},
      lang: 'en' | 'ru' = 'en',
    ) => {
      const { q } = await render(detail({ text: t, pageCount: 12, ...change }), lang);
      const line = q('doc-text');
      // Its parts, as the page shows them: CSS puts a ` · ` between them.
      return line
        ? [...line.querySelectorAll('span')].map((part) => part.textContent?.trim()).join(' · ')
        : null;
    };
    const ready = (pagesRead: number, pagesWithText: number) =>
      ({ status: 'ready', pagesRead, pagesWithText }) as const;
    expect(await text({ status: null, pagesRead: null, pagesWithText: null })).toBeNull();
    expect(await text({ status: 'pending', pagesRead: null, pagesWithText: null })).toBe(
      'Recognizing text…',
    );
    expect(await text(ready(12, 12))).toBe('Text on 12 pages');
    expect(await text(ready(100, 90), { pageCount: 340 })).toBe(
      'Text on 90 pages · first 100 of 340 pages read',
    );
    expect(await text(ready(1, 1), { mime: 'image/jpeg', pageCount: null })).toBe('Text found');
    expect(await text(ready(1, 0), { mime: 'image/jpeg', pageCount: null })).toBe('No text found');
    expect(await text(ready(12, 0))).toBe('No text found');
    expect(await text({ status: 'failed', pagesRead: null, pagesWithText: null })).toBe(
      'Could not recognize the text',
    );
    expect(await text(ready(1, 1), { pageCount: 1 }, 'ru')).toBe('Текст на 1 странице');
    expect(await text(ready(3, 3), { pageCount: 3 }, 'ru')).toBe('Текст на 3 страницах');
    expect(await text(ready(5, 5), { pageCount: 5 }, 'ru')).toBe('Текст на 5 страницах');
  });

  it('downloads always, and opens only a PDF in the browser', async () => {
    const pdf = await render();
    expect(pdf.q('doc-download')?.getAttribute('href')).toBe('/api/v1/assets/d1/original');
    expect(pdf.q('doc-open')?.getAttribute('href')).toBe('/api/v1/assets/d1/original?inline=1');
    expect(pdf.q('doc-open')?.getAttribute('target')).toBe('_blank');
    const image = await render(detail({ mime: 'image/jpeg', pageCount: null }));
    expect(image.q('doc-open')).toBeNull();
  });

  it('saves only the fields that changed', async () => {
    const { q, http, settle, el } = await render();
    q('doc-edit')!.click();
    await settle();
    http.expectOne('/api/v1/tags').flush({ tags: [{ name: 'Паспорт', photos: 0, documents: 1 }] });
    http
      .expectOne('/api/v1/people')
      .flush({ people: [{ id: 'p1', name: 'Иван', documentCount: 1 }] });
    await settle();
    const title = q<HTMLInputElement>('doc-title-input')!;
    title.value = '  Паспорт Ивана Петровича ';
    title.dispatchEvent(new Event('input'));
    await settle();
    q('doc-save')!.click();
    await settle();
    const patch = http.expectOne({ method: 'PATCH', url: '/api/v1/documents/d1' });
    expect(patch.request.body).toEqual({ title: 'Паспорт Ивана Петровича' });
    patch.flush(detail({ title: 'Паспорт Ивана Петровича' }));
    await settle();
    expect(q('doc-title')?.textContent).toContain('Паспорт Ивана Петровича');
    expect(el.querySelector('[data-test="doc-save"]')).toBeNull();
  });

  it('suggests tags used on photos too', async () => {
    const { q, http, settle, fixture } = await render();
    q('doc-edit')!.click();
    await settle();
    http.expectOne('/api/v1/tags').flush({ tags: [{ name: 'Дача', photos: 3, documents: 0 }] });
    http.expectOne('/api/v1/people').flush({ people: [] });
    await settle();
    const field = fixture.debugElement.query((de) => de.componentInstance instanceof TagInput)!
      .componentInstance as TagInput;
    expect(field.suggestions()).toEqual(['Дача']);
  });

  it('says what is wrong with an empty title or a date it cannot read, and will not save', async () => {
    const { q, http, settle } = await render();
    q('doc-edit')!.click();
    await settle();
    http.match(() => true).forEach((req) => req.flush({ tags: [], people: [] }));
    const title = q<HTMLInputElement>('doc-title-input')!;
    title.value = '   ';
    title.dispatchEvent(new Event('input'));
    title.dispatchEvent(new Event('blur'));
    const date = q<HTMLInputElement>('doc-date-input')!;
    date.value = '99/99/9999';
    date.dispatchEvent(new Event('input'));
    date.dispatchEvent(new Event('blur'));
    await settle();
    expect(q('doc-title-error')?.textContent).toContain('Enter a title');
    expect(q('doc-date-error')?.textContent).toContain('real date');
    expect(q<HTMLButtonElement>('doc-save')!.disabled).toBe(true);
  });

  it('Cancel drops the edits', async () => {
    const { q, http, settle } = await render();
    q('doc-edit')!.click();
    await settle();
    http.match(() => true).forEach((req) => req.flush({ tags: [], people: [] }));
    const title = q<HTMLInputElement>('doc-title-input')!;
    title.value = 'Другое';
    title.dispatchEvent(new Event('input'));
    q('doc-cancel')!.click();
    await settle();
    expect(q('doc-title')?.textContent).toContain('Паспорт Ивана');
    http.expectNone({ method: 'PATCH' });
  });

  it('a save error is said in words', async () => {
    const { q, http, settle, snack } = await render();
    q('doc-edit')!.click();
    await settle();
    http.match(() => true).forEach((req) => req.flush({ tags: [], people: [] }));
    const title = q<HTMLInputElement>('doc-title-input')!;
    title.value = 'Новое';
    title.dispatchEvent(new Event('input'));
    await settle();
    q('doc-save')!.click();
    await settle();
    http
      .expectOne({ method: 'PATCH' })
      .flush({ code: 'PERSON_NOT_FOUND', params: { id: 'p1' } }, { status: 404, statusText: 'x' });
    await settle();
    expect(snack.open).toHaveBeenCalledWith('That person was deleted. Pick again', undefined, {
      duration: 6000,
    });
  });

  it('adding a name someone already has picks that person', async () => {
    const { q, http, settle, fixture, snack, el } = await render();
    q('doc-edit')!.click();
    await settle();
    http.expectOne('/api/v1/tags').flush({ tags: [] });
    http
      .expectOne('/api/v1/people')
      .flush({ people: [{ id: 'p1', name: 'Иван', documentCount: 1 }] });
    await settle();
    (
      fixture.debugElement.query((de) => de.componentInstance instanceof PersonInput)!
        .componentInstance as PersonInput
    ).create.emit('Пётр');
    await settle();
    http
      .expectOne({ method: 'POST', url: '/api/v1/people' })
      .flush(
        { code: 'PERSON_NAME_TAKEN', params: { id: 'p3' } },
        { status: 409, statusText: 'Conflict' },
      );
    await settle();
    http.expectOne('/api/v1/people').flush({
      people: [
        { id: 'p1', name: 'Иван', documentCount: 1 },
        { id: 'p3', name: 'Пётр', documentCount: 0 },
      ],
    });
    await settle();
    const chips = [...el.querySelectorAll('[data-test="person"]')].map((c) => c.textContent);
    expect(chips).toEqual([expect.stringContaining('Иван'), expect.stringContaining('Пётр')]);
    expect(snack.open).not.toHaveBeenCalled();
  });

  it('Move to photos switches the kind, offers Undo and leaves for the list', async () => {
    const { q, http, settle, snack, action, navigate } = await render(
      detail({ mime: 'image/jpeg', canMoveToPhotos: true }),
    );
    q('doc-to-photos')!.click();
    await settle();
    const req = http.expectOne({ method: 'POST', url: '/api/v1/assets/kind' });
    expect(req.request.body).toEqual({ ids: ['d1'], kind: 'photo' });
    req.flush({ changed: ['d1'] });
    await settle();
    expect(snack.open).toHaveBeenCalledWith('Moved to photos', 'Undo', { duration: 8000 });
    expect(navigate).toHaveBeenCalledWith('/documents');
    action.next();
    const undo = http.expectOne({ method: 'POST', url: '/api/v1/assets/kind' });
    expect(undo.request.body).toEqual({ ids: ['d1'], kind: 'document' });
  });

  it('Delete moves it to the trash with an Undo', async () => {
    const { q, http, settle, snack, action, navigate } = await render();
    q('doc-delete')!.click();
    await settle();
    const req = http.expectOne({ method: 'POST', url: '/api/v1/assets/delete' });
    expect(req.request.body).toEqual({ ids: ['d1'] });
    req.flush({ deleted: ['d1'] });
    await settle();
    expect(snack.open).toHaveBeenCalledWith('Moved to the trash', 'Undo', { duration: 8000 });
    expect(navigate).toHaveBeenCalledWith('/documents');
    action.next();
    expect(http.expectOne({ method: 'POST', url: '/api/v1/assets/restore' }).request.body).toEqual({
      ids: ['d1'],
    });
  });

  it('shows the family the document, with an Undo', async () => {
    const { q, http, settle, snack } = await render(detail({ visibility: 'private' }));
    q('doc-share')!.click();
    await settle();
    const req = http.expectOne({ method: 'POST', url: '/api/v1/assets/visibility' });
    expect(req.request.body).toEqual({ ids: ['d1'], visibility: 'family' });
    req.flush({ changed: ['d1'] });
    await settle();
    expect(snack.open).toHaveBeenCalledWith('The family sees it now', 'Undo', { duration: 8000 });
    expect(q('doc-make-private')).not.toBeNull();
  });

  describe('turning', () => {
    type Edits = NonNullable<DocumentDetail['edits']>;
    const still = { wanted: null, failed: false };
    const upright: Edits = { ...still, turn: 0, pictureVersion: 0, width: 300, height: 200 };
    const turned: Edits = { ...still, turn: 90, pictureVersion: 1, width: 200, height: 300 };
    const image = (change: Partial<DocumentDetail> = {}) =>
      detail({ mime: 'image/jpeg', pageCount: null, edits: upright, ...change });
    const href = (el: Element | null) => el?.getAttribute('href');

    it('an image one may edit is turned by the button', async () => {
      const { q, turns, settle } = await render(image());
      expect(q('doc-turn')?.textContent).toContain('Turn');
      q('doc-turn')!.click();
      expect(turns.press).toHaveBeenCalledExactlyOnceWith('d1', upright);
      q('doc-edit')!.click();
      await settle();
      expect(q('doc-turn')).toBeNull();
    });

    it.each([
      ['a PDF', { mime: 'application/pdf', edits: null }],
      ['one of others, for a viewer', { canEdit: false }],
      ['one still without its preview', { status: 'processing' }],
    ] as const)('not %s', async (_, change) => {
      const { q } = await render(image(change));
      expect(q('doc-title')).not.toBeNull();
      expect(q('doc-turn')).toBeNull();
    });

    it('meanwhile the picture is turned inside its frame, and cannot be downloaded', async () => {
      const { q, turns, settle } = await render(image({ edits: turned, pictureVersion: 1 }));
      turns.turn('d1', 90);
      await settle();
      const picture = q('doc-preview')!;
      // On its side, 200 by 300 has to be 133 by 200.
      expect(picture.style.transform).toMatch(/^rotate\(90deg\) scale\(0\.666/);
      expect(picture.classList).toContain('turning');
      expect(q('doc-download')?.getAttribute('aria-disabled')).toBe('true');
      expect(q('doc-download-original')?.getAttribute('aria-disabled')).toBe('true');
      turns.turn('d1', 180);
      await settle();
      expect(picture.style.transform).toBe('rotate(180deg) scale(1)');
      turns.turn('d1', 0);
      await settle();
      expect(picture.style.transform).toBe('');
      expect(picture.classList).not.toContain('turning');
    });

    it('then the new picture is there, and the document is read again', async () => {
      const { q, http, settle } = await render(image({ canMoveToPhotos: true }));
      TestBed.inject(PictureChanges).tell({ id: 'other', edits: turned });
      TestBed.inject(PictureChanges).tell({ id: 'd1', edits: turned });
      await settle();
      const picture = () => q('doc-preview')?.getAttribute('src');
      // At once, before the answer.
      expect(picture()).toBe('/api/v1/assets/d1/preview?v=1');
      const pending = { status: 'pending', pagesRead: null, pagesWithText: null } as const;
      http
        .expectOne('/api/v1/documents/d1')
        .flush(image({ edits: turned, pictureVersion: 1, size: 5678, text: pending }));
      await settle();
      expect(picture()).toBe('/api/v1/assets/d1/preview?v=1');
      expect(q('doc-text')?.textContent).toContain('Recognizing text…');
    });

    it('a document that could not be read again stays on the page', async () => {
      const { q, http, settle } = await render(image());
      TestBed.inject(PictureChanges).tell({ id: 'd1', edits: turned });
      await settle();
      http
        .expectOne('/api/v1/documents/d1')
        .flush(null, { status: 500, statusText: 'Internal Server Error' });
      await settle();
      expect(q('doc-error')).toBeNull();
      expect(q('doc-title')?.textContent).toContain('Паспорт Ивана');
    });

    it('downloads the picture as shown, and the uploaded file when it is another', async () => {
      const plain = await render(image());
      expect(href(plain.q('doc-download'))).toBe('/api/v1/assets/d1/file');
      expect(plain.q('doc-download-original')).toBeNull();
      const { q } = await render(image({ edits: turned, pictureVersion: 1, canEdit: false }));
      expect(href(q('doc-download'))).toBe('/api/v1/assets/d1/file?v=1');
      expect(href(q('doc-download-original'))).toBe('/api/v1/assets/d1/original');
      expect(q('doc-download-original')?.textContent).toContain('Download original file');
    });

    it('a copy still being made is waited for; leaving sends the turn at once', async () => {
      const wanted: Edits = { ...upright, wanted: 90 };
      const { turns, fixture } = await render(image({ edits: wanted }));
      expect(turns.follow).toHaveBeenCalledWith('d1', wanted);
      expect(turns.flush).not.toHaveBeenCalled();
      fixture.destroy();
      expect(turns.flush).toHaveBeenCalledExactlyOnceWith('d1');
    });

    it('says that it failed, and tries again', async () => {
      const { turns, snack, action } = await render(image());
      turns.fail('d1');
      expect(snack.open).toHaveBeenCalledWith("Couldn't turn the picture", 'Retry', {
        duration: 8000,
      });
      action.next();
      expect(turns.retry).toHaveBeenCalledExactlyOnceWith('d1');
    });
  });

  it('a document that is gone, or never was, says so', async () => {
    const { q } = await render(404, 'ru');
    expect(q('doc-not-found')?.textContent).toMatch(/[а-я]/);
  });

  it("the header's Upload makes documents here", async () => {
    await render();
    expect(TestBed.inject(UploadHub).pageKind()).toBe('document');
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/document.page.html`)).toBe('');
  });
});
