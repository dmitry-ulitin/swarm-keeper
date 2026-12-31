import { TestBed } from '@angular/core/testing';
import { PictureChanges, UploadHub } from '@swarm-keeper/web-core';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type DocumentDetail, PageUploads } from '../data-access';
import { ConfirmShowPageDialog, ConfirmSplitDialog } from '../ui';
import { ChooseDocumentsDialog } from './choose-documents.dialog';
import { FEATURE, UI, literalText } from './testing';
import { detail, render } from './testing-page';

type Page = NonNullable<DocumentDetail['pages']>[number];
type Edits = Page['edits'];

const upright: Edits = {
  ...{ turn: 0, wanted: null, failed: false, pictureVersion: 0, width: 300, height: 200 },
};
const turned: Edits = { ...upright, turn: 90, pictureVersion: 1, width: 200, height: 300 };
const page = (id: string, number: number, change: Partial<Page> = {}): Page => ({
  ...{ id, number, originalName: `${id}.jpg`, size: 10, pictureVersion: 0, edits: upright },
  ...change,
});
/** A document of the caller's with these pages, its PDF ready. */
const joined = (ids: string[], change: Partial<DocumentDetail> = {}) =>
  detail({
    ...{ pages: ids.map((id, n) => page(id, n + 1)), pageCount: ids.length, pdf: 'ready' },
    ...{ canArrange: true, size: 2048 },
    ...change,
  });
const NO_TEXT = { status: null, pagesRead: null, pagesWithText: null } as const;
const READING = { status: 'pending', pagesRead: null, pagesWithText: null } as const;

type View = Awaited<ReturnType<typeof render>>;
const all = (view: View, test: string) => [
  ...view.el.querySelectorAll<HTMLElement>(`[data-test="${test}"]`),
];
/** The items of a page's menu (from 1), by their `data-test`. */
async function menu(view: View, number: number): Promise<Record<string, HTMLElement>> {
  all(view, 'page-menu')[number - 1]!.click();
  await view.settle();
  const items = document.querySelectorAll<HTMLElement>('.cdk-overlay-container [data-test]');
  return Object.fromEntries([...items].map((item) => [item.dataset['test']!, item]));
}
const shown = (view: View) => all(view, 'page-picture').map((img) => img.getAttribute('src'));

describe('the pages of a document', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => el.remove());
  });

  it('shows every page with its number and menu', async () => {
    const view = await render(joined(['a', 'b', 'c']));
    expect(all(view, 'doc-page').map((li) => li.textContent?.trim())).toEqual([
      ...['Page 1', 'Page 2', 'Page 3'],
    ]);
    expect(shown(view)).toEqual(['a', 'b', 'c'].map((id) => `/api/v1/assets/${id}/preview`));
    expect(view.q('doc-preview')).toBeNull();
    expect(view.q('doc-to-photos')).toBeNull();
    expect(view.q('doc-turn')).toBeNull();
    expect(view.el.textContent).toContain('3 pages');
    expect(view.el.textContent).not.toContain('scan.pdf');
    const [open, original] = ['page-turn', 'page-original'];
    const takeOut = 'page-take-out';
    expect(Object.keys(await menu(view, 1))).toEqual([open, 'page-down', original, takeOut]);
  });

  it('offers Up and Down where there is somewhere to go', async () => {
    const middle = await menu(await render(joined(['a', 'b', 'c'])), 2);
    expect(Object.keys(middle)).toEqual(
      expect.arrayContaining(['page-turn', 'page-up', 'page-down', 'page-take-out']),
    );
    expect(middle['page-original']!.getAttribute('href')).toBe('/api/v1/assets/b/original');
    document.querySelector('.cdk-overlay-container')!.remove();
    expect(Object.keys(await menu(await render(joined(['a', 'b', 'c'])), 3))).not.toContain(
      'page-down',
    );
  });

  it('lets only its owner arrange, and only who may edit turn', async () => {
    const other = await render(joined(['a', 'b'], { canArrange: false }));
    expect(other.q('doc-split')).toBeNull();
    expect(Object.keys(await menu(other, 1))).toEqual(['page-turn', 'page-original']);
    document.querySelector('.cdk-overlay-container')!.remove();
    const viewer = await render(joined(['a', 'b'], { canArrange: false, canEdit: false }));
    expect(Object.keys(await menu(viewer, 1))).toEqual(['page-original']);
  });

  it('turns one page', async () => {
    const view = await render(joined(['a', 'b']));
    const { turns, http, settle } = view;
    expect(turns.follow).toHaveBeenCalledWith('b', upright);
    (await menu(view, 2))['page-turn']!.click();
    expect(turns.press).toHaveBeenCalledExactlyOnceWith('b', upright);
    turns.turn('b', 90);
    await settle();
    expect(all(view, 'page-picture').map((img) => img.style.transform)).toEqual([
      '',
      expect.stringMatching(/^rotate\(90deg\) scale\(0\.666/),
    ]);
    // What was asked for is not in the PDF there is.
    expect(view.q('doc-download')?.getAttribute('aria-disabled')).toBe('true');
    expect(view.q('doc-pdf-state')?.textContent).toContain('Preparing the PDF…');

    turns.turn('b', 0);
    TestBed.inject(PictureChanges).tell({ id: 'b', edits: turned });
    await settle();
    expect(shown(view)).toEqual(['/api/v1/assets/a/preview', '/api/v1/assets/b/preview?v=1']);
    const pages = [page('a', 1), page('b', 2, { edits: turned, pictureVersion: 1 })];
    http.expectOne('/api/v1/documents/d1').flush(joined(['a', 'b'], { pages, pdf: 'making' }));
    await settle();
    expect(shown(view)[1]).toBe('/api/v1/assets/b/preview?v=1');
    expect(view.q('doc-download')?.getAttribute('aria-disabled')).toBe('true');
    view.fixture.destroy();
    expect(turns.flush).toHaveBeenCalledWith('a');
    expect(turns.flush).toHaveBeenCalledWith('b');
  });

  it('waits for the PDF', async () => {
    const view = await render(joined(['a', 'b'], { pdf: 'making', text: READING }));
    const { http, q } = view;
    const disabled = (test: string) => q(test)?.getAttribute('aria-disabled') === 'true';
    expect(q('doc-download')?.textContent).toContain('Download PDF');
    expect([disabled('doc-download'), disabled('doc-open')]).toEqual([true, true]);
    expect(q('doc-pdf-state')?.textContent).toContain('Preparing the PDF…');
    http.expectNone('/api/v1/documents/d1');
    view.fixture.destroy();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    const fresh = render(joined(['a', 'b'], { pdf: 'making', text: READING }));
    await later(50);
    const again = await fresh;
    const answer = (change: Partial<DocumentDetail>) =>
      again.http.expectOne('/api/v1/documents/d1').flush(joined(['a', 'b'], change));
    for (let asked = 0; asked < 30; asked++) {
      await later(1000);
      answer({ pdf: 'making', text: READING });
      await later(0);
    }
    await later(1000);
    again.http.expectNone('/api/v1/documents/d1');
    await later(4000);
    // The PDF is there, the text is still read.
    answer({ pdf: 'ready', text: READING });
    await later(50);
    expect(again.q('doc-download')?.getAttribute('aria-disabled')).not.toBe('true');
    expect(again.q('doc-pdf-state')).toBeNull();
    await later(5000);
    answer({ pdf: 'ready', text: NO_TEXT });
    await later(20_000);
    again.http.expectNone('/api/v1/documents/d1');
  });

  it('stops asking when it is left', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const opened = render(joined(['a', 'b'], { pdf: 'making' }));
    await vi.advanceTimersByTimeAsync(50);
    const { http, fixture } = await opened;
    fixture.destroy();
    await vi.advanceTimersByTimeAsync(10_000);
    http.expectNone('/api/v1/documents/d1');
  });

  it('offers another try', async () => {
    const { q, http, settle } = await render(joined(['a', 'b'], { pdf: 'failed' }));
    expect(q('doc-pdf-state')?.textContent).toContain('The PDF could not be made');
    expect(q('doc-download')?.getAttribute('aria-disabled')).toBe('true');
    q('doc-pdf-retry')!.click();
    await settle();
    http
      .expectOne({ method: 'POST', url: '/api/v1/documents/d1/pdf' })
      .flush(joined(['a', 'b'], { pdf: 'making' }));
    await settle();
    expect(q('doc-pdf-state')?.textContent).toContain('Preparing the PDF…');
    expect(q('doc-pdf-retry')).toBeNull();
  });

  it('moves a page', async () => {
    const view = await render(joined(['a', 'b', 'c']));
    (await menu(view, 3))['page-up']!.click();
    await view.settle();
    const req = view.http.expectOne({ method: 'PUT', url: '/api/v1/documents/d1/pages' });
    expect(req.request.body).toEqual({ assetIds: ['a', 'c', 'b'] });
    req.flush(joined(['a', 'c', 'b'], { pdf: 'making' }));
    await view.settle();
    expect(shown(view)[1]).toBe('/api/v1/assets/c/preview');
    expect(all(view, 'doc-page')[1]!.textContent).toContain('Page 2');
  });

  it('takes a page out, with Undo', async () => {
    const view = await render(joined(['a', 'b', 'c']));
    const { http, settle, snack, action } = view;
    (await menu(view, 1))['page-take-out']!.click();
    await settle();
    http
      .expectOne({ method: 'DELETE', url: '/api/v1/documents/d1/pages/a' })
      .flush(joined(['b', 'c'], { pdf: 'making' }));
    await settle();
    expect(all(view, 'doc-page')).toHaveLength(2);
    expect(snack.open).toHaveBeenCalledWith('Taken out of the document', 'Undo', {
      duration: 8000,
    });
    action.next();
    await settle();
    const undo = http.expectOne({ method: 'POST', url: '/api/v1/documents/d1/pages' });
    expect(undo.request.body).toEqual({ assetIds: ['a'], at: 1 });
    undo.flush(joined(['a', 'b', 'c'], { pdf: 'making' }));
    await settle();
    expect(all(view, 'doc-page')).toHaveLength(3);
  });

  it('goes to the document’s new address', async () => {
    const view = await render(joined(['a', 'b']));
    const { http, settle, navigate, action } = view;
    (await menu(view, 1))['page-take-out']!.click();
    await settle();
    http
      .expectOne({ method: 'DELETE' })
      .flush(detail({ id: 'b', mime: 'image/jpeg', pageCount: null, edits: upright }));
    await settle();
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/documents/b', { replaceUrl: true });
    action.next();
    await settle();
    http
      .expectOne({ method: 'POST', url: '/api/v1/documents/b/pages' })
      .flush(joined(['a', 'b'], { id: 'd2' }));
    await settle();
    expect(navigate).toHaveBeenLastCalledWith('/documents/d2', { replaceUrl: true });
  });

  it('opened by one of its pages goes to its own address', async () => {
    const { navigate, q } = await render(joined(['d1', 'b'], { id: 'whole' }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/documents/whole', { replaceUrl: true });
    expect(q('doc-download')?.getAttribute('href')).toBe('/api/v1/assets/whole/original');
  });

  it('reads again when the pages have changed elsewhere', async () => {
    const view = await render(joined(['a', 'b', 'c']));
    const { http, settle, snack } = view;
    (await menu(view, 1))['page-down']!.click();
    await settle();
    http
      .expectOne({ method: 'PUT' })
      .flush({ code: 'PAGES_CHANGED', params: {} }, { status: 409, statusText: 'Conflict' });
    // Not `settle`: the page is not stable until the document is read.
    await vi.waitFor(() => http.expectOne('/api/v1/documents/d1').flush(joined(['c', 'a'])));
    await settle();
    expect(snack.open).toHaveBeenCalledWith(
      'The pages have changed meanwhile. Here they are as they are now',
      undefined,
      { duration: 6000 },
    );
    expect(shown(view)).toEqual(['/api/v1/assets/c/preview', '/api/v1/assets/a/preview']);
  });

  it('asks before taking apart', async () => {
    const { q, http, settle, snack, navigate, dialog } = await render(joined(['a', 'b']));
    dialog.open.mockReturnValueOnce({ afterClosed: () => of(false) });
    q('doc-split')!.click();
    await settle();
    expect(dialog.open).toHaveBeenCalledWith(ConfirmSplitDialog);
    http.expectNone({ method: 'POST' });
    q('doc-split')!.click();
    await settle();
    http
      .expectOne({ method: 'POST', url: '/api/v1/documents/d1/split' })
      .flush({ assetIds: ['a', 'b'] });
    await settle();
    expect(snack.open).toHaveBeenCalledWith(
      'Taken apart: every page is back where it was',
      undefined,
      { duration: 6000 },
    );
    expect(navigate).toHaveBeenCalledWith('/documents');
  });

  describe('adding', () => {
    const single = (change: Partial<DocumentDetail> = {}) =>
      detail({
        ...{ mime: 'image/jpeg', pageCount: null, edits: upright, canArrange: true },
        ...{ visibility: 'private', ...change },
      });
    const pick = (view: View, names: string[]) => {
      const input = view.q<HTMLInputElement>('add-files')!;
      const files = names.map((name) => new File(['x'], name));
      Object.defineProperty(input, 'files', { value: files, configurable: true });
      input.dispatchEvent(new Event('change'));
    };
    const choose = async (view: View, item: string) => {
      view.q('doc-add-page')!.click();
      await view.settle();
      document.querySelector<HTMLElement>(`.cdk-overlay-container [data-test="${item}"]`)!.click();
      await view.settle();
    };

    it('is there for whoever may arrange, with one picture too', async () => {
      expect((await render(single())).q('doc-add-page')?.textContent).toContain('Add a page');
      expect((await render(joined(['a', 'b']))).q('doc-add-page')).not.toBeNull();
      expect((await render(single({ canArrange: false }))).q('doc-add-page')).toBeNull();
    });

    it('uploads the files chosen, then shows the document as it is', async () => {
      const view = await render(single());
      const uploads = TestBed.inject(PageUploads);
      const add = vi.spyOn(uploads, 'add');
      const input = view.q<HTMLInputElement>('add-files')!;
      const click = vi.spyOn(input, 'click').mockImplementation(() => undefined);
      expect(input.accept).toBe('image/*,.heic,.heif,.dng');
      expect(input.multiple).toBe(true);
      await choose(view, 'add-upload');
      expect(view.dialog.open).not.toHaveBeenCalled();
      expect(click).toHaveBeenCalledOnce();
      pick(view, ['back.jpg']);
      await view.settle();
      expect(add).toHaveBeenCalledExactlyOnceWith('d1', [expect.any(File)]);
    });

    it('shows what was added while it is on the screen, and only this document', async () => {
      const view = await render(joined(['a', 'b']));
      const uploads = TestBed.inject(PageUploads);
      const put = async (id: string, answer: DocumentDetail) => {
        const added = uploads.put(id, ['c']);
        view.http.expectOne({ method: 'POST', url: `/api/v1/documents/${id}/pages` }).flush(answer);
        await added;
        await view.settle();
      };
      await put('other', joined(['x', 'y', 'c'], { id: 'other' }));
      expect(all(view, 'doc-page')).toHaveLength(2);
      await put('d1', joined(['a', 'b', 'c'], { pdf: 'making' }));
      expect(all(view, 'doc-page')).toHaveLength(3);
    });

    it('says that pages are on their way', async () => {
      const view = await render(joined(['a', 'b']));
      TestBed.inject(UploadHub).requests.subscribe((r) => r.assets?.(new Promise(() => undefined)));
      pick(view, ['c.jpg']);
      await view.settle();
      expect(view.q('doc-adding')?.textContent).toContain('Adding pages…');
    });

    it('chooses from Documents', async () => {
      const view = await render(single());
      const chosen = [{ id: 'back', visibility: 'private' }];
      view.dialog.open.mockReturnValueOnce({ afterClosed: () => of(chosen) } as never);
      await choose(view, 'add-choose');
      expect(view.dialog.open).toHaveBeenCalledExactlyOnceWith(
        ChooseDocumentsDialog,
        expect.objectContaining({ data: { except: 'd1' } }),
      );
      const req = view.http.expectOne({ method: 'POST', url: '/api/v1/documents/d1/pages' });
      expect(req.request.body).toEqual({ assetIds: ['back'] });
      req.flush(joined(['d1', 'back'], { id: 'whole' }));
      await view.settle();
      expect(view.navigate).toHaveBeenCalledExactlyOnceWith('/documents/whole', {
        replaceUrl: true,
      });
    });

    it('asks before a private picture is shown to the family', async () => {
      const view = await render(joined(['a', 'b'], { visibility: 'family' }));
      const click = vi.spyOn(view.q('add-files')!, 'click').mockImplementation(() => undefined);
      const answer = (value: unknown) =>
        view.dialog.open.mockReturnValueOnce({ afterClosed: () => of(value) } as never);
      answer(false);
      await choose(view, 'add-upload');
      expect(view.dialog.open).toHaveBeenLastCalledWith(ConfirmShowPageDialog);
      expect(click).not.toHaveBeenCalled();
      answer(true);
      await choose(view, 'add-upload');
      expect(click).toHaveBeenCalledOnce();

      // From the list: only for a private one.
      view.dialog.open.mockClear();
      answer([{ id: 'c', visibility: 'private' }]);
      answer(false);
      await choose(view, 'add-choose');
      expect(view.dialog.open).toHaveBeenCalledTimes(2);
      view.http.expectNone({ method: 'POST' });
      view.dialog.open.mockClear();
      answer([{ id: 'c', visibility: 'family' }]);
      await choose(view, 'add-choose');
      expect(view.dialog.open).toHaveBeenCalledOnce();
      view.http.expectOne({ method: 'POST', url: '/api/v1/documents/d1/pages' });
    });

    it('does not ask in a personal archive', async () => {
      const view = await render(joined(['a', 'b'], { visibility: 'family' }), 'en', true);
      const click = vi.spyOn(view.q('add-files')!, 'click').mockImplementation(() => undefined);
      await choose(view, 'add-upload');
      expect(view.dialog.open).not.toHaveBeenCalled();
      expect(click).toHaveBeenCalledOnce();
    });

    it('tells the uploads of the new id a change gave the document', async () => {
      const view = await render(joined(['a', 'b']));
      const moved = vi.spyOn(TestBed.inject(PageUploads), 'moved');
      (await menu(view, 1))['page-take-out']!.click();
      await view.settle();
      view.http.expectOne({ method: 'DELETE' }).flush(single({ id: 'b' }));
      await view.settle();
      expect(moved).toHaveBeenCalledWith('d1', 'b');
    });
  });

  it('has no literal text in its templates', () => {
    for (const path of [`${FEATURE}/document-pages.html`, `${UI}/confirm-split.dialog.html`]) {
      expect(literalText(path)).toBe('');
    }
  });
});
