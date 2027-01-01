import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type GuestZip, POLL_MS } from '../data-access';
import { LINK, UI, aGuestAlbum, aGuestItem, literalText, setup } from './testing';

const ZIP = `${LINK}/zip`;

const aZip = (change: Partial<GuestZip> = {}): GuestZip => ({
  id: 'z1',
  status: 'queued',
  done: 0,
  total: 48,
  size: null,
  ...change,
});

const dialog = () => document.querySelector<HTMLElement>('mat-dialog-container');
const inDialog = (test: string) =>
  dialog()?.querySelector<HTMLElement>(`[data-test="${test}"]`) ?? null;

/** The page with its album read. */
async function page(album = aGuestAlbum(), lang: 'en' | 'ru' = 'en', address = '/s/abc') {
  const r = await setup(lang, address);
  await r.open([aGuestItem('x')], album);
  const press = () => r.click('download-album');
  return { ...r, press };
}

describe('Download of a shared album', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  it('downloads at once what is ready', async () => {
    const r = await page();
    expect(r.q('download-album')!.textContent!.trim()).toBe('Download album');
    await r.press();
    expect(dialog()).toBeNull();
    await r.answer(ZIP, aZip({ status: 'ready' }));
    expect(dialog()).toBeNull();
    expect(r.opened).toEqual([`${ZIP}/z1/file`]);
    r.http.verify();
  });

  it('waits with the progress, then downloads', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = await page();
    await r.press();
    await r.answer(ZIP, aZip());
    expect(dialog()!.textContent).toContain('Preparing the album');
    expect(dialog()!.textContent).toContain('The download will start by itself.');
    expect(inDialog('zip-progress')!.textContent!.trim()).toBe('Waiting in line…');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await r.answer(`${ZIP}/z1`, aZip({ status: 'building', done: 30 }));
    expect(inDialog('zip-progress')!.textContent!.trim()).toBe('30 of 48');
    expect(dialog()!.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe(
      '63',
    );
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await r.answer(`${ZIP}/z1`, aZip({ status: 'ready', done: 48 }));
    expect(dialog()).toBeNull();
    expect(r.opened).toEqual([`${ZIP}/z1/file`]);
  });

  it('announces changes of state, not every number', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = await page();
    await r.press();
    await r.answer(ZIP, aZip());
    const live = () => [
      ...dialog()!.querySelectorAll('[role="status"], [role="alert"], [aria-live]'),
    ];
    const said = () => live().map((one) => one.textContent!.trim());
    expect(said()).toEqual(['Waiting in line…']);
    for (const done of [30, 31]) {
      await vi.advanceTimersByTimeAsync(POLL_MS);
      await r.answer(`${ZIP}/z1`, aZip({ status: 'building', done }));
      expect(inDialog('zip-progress')!.textContent!.trim()).toBe(`${done} of 48`);
      expect(said()).toEqual(['Preparing the album']);
    }
    const bar = dialog()!.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute('aria-label')).toBe('Preparing the album');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await r.answer(`${ZIP}/z1`, aZip({ status: 'failed' }));
    expect(said()).toEqual(["Couldn't prepare the album"]);
  });

  it('offers to try again when it failed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = await page();
    await r.press();
    await r.answer(ZIP, aZip());
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await r.answer(`${ZIP}/z1`, aZip({ status: 'failed' }));
    // The title says it, once on the screen, with no space before it.
    expect(dialog()!.querySelector('h2')!.textContent).toBe("Couldn't prepare the album");
    expect(dialog()!.querySelector('mat-dialog-content')).toBeNull();
    inDialog('zip-retry')!.focus();
    inDialog('zip-retry')!.click();
    await r.settle();
    expect(inDialog('zip-retry')).toBeNull();
    // Its button is gone: the focus stays in the dialog.
    expect(document.activeElement).toBe(inDialog('zip-cancel'));
    expect(dialog()!.querySelector('h2')!.textContent).toBe('Preparing the album');
    await r.answer(ZIP, aZip({ id: 'z2', status: 'ready' }));
    expect(dialog()).toBeNull();
    expect(r.opened).toEqual([`${ZIP}/z2/file`]);
  });

  it('Cancel only stops waiting', async () => {
    const cancel = [
      () => inDialog('zip-cancel')!.click(),
      () => document.querySelector<HTMLElement>('.cdk-overlay-backdrop')!.click(),
      () =>
        dialog()!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }),
        ),
    ];
    for (const how of cancel) {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const r = await page();
      await r.press();
      await r.answer(ZIP, aZip());
      how();
      await r.settle();
      expect(dialog()).toBeNull();
      await vi.advanceTimersByTimeAsync(POLL_MS * 2);
      r.http.verify();
      expect(r.opened).toEqual([]);
      // It may be asked for again.
      await r.press();
      await r.answer(ZIP, aZip());
      expect(dialog()).not.toBeNull();
      vi.useRealTimers();
    }
  });

  it('stops waiting when the page is left', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = await page();
    await r.press();
    await r.answer(ZIP, aZip());
    await r.harness.navigateByUrl('/elsewhere');
    await r.settle();
    expect(dialog()).toBeNull();
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    r.http.verify();

    const other = await page();
    await other.press();
    const late = other.http.expectOne(ZIP);
    await other.harness.navigateByUrl('/elsewhere');
    late.flush(aZip({ status: 'ready' }));
    await other.settle();
    expect(other.opened).toEqual([]);
  });

  it('says when the album is too large', async () => {
    const text = 'The album is too large to download whole. Photos can be downloaded one by one.';
    let r = await page(aGuestAlbum({ tooLarge: true }));
    expect(r.q('download-album')).toBeNull();
    expect(r.q('zip-too-large')!.textContent!.trim()).toBe(text);

    r = await page();
    await r.press();
    const request = r.http.expectOne(ZIP);
    request.flush({ code: 'EXPORT_TOO_LARGE', params: {} }, { status: 422, statusText: 'No' });
    await r.settle();
    expect(dialog()).toBeNull();
    expect(r.q('download-album')).toBeNull();
    expect(r.q('zip-too-large')!.textContent!.trim()).toBe(text);
  });

  it('has no button for an empty album', async () => {
    const r = await setup();
    await r.open([], aGuestAlbum({ count: 0, cover: null }));
    expect(r.q('download-album')).toBeNull();
    expect(r.q('zip-too-large')).toBeNull();
  });

  it('says when the link was closed meanwhile', async () => {
    const r = await page();
    await r.press();
    await r.refuse(ZIP, 404);
    expect(r.q('not-available')).not.toBeNull();
    expect(dialog()).toBeNull();
    expect(r.q('download-album')).toBeNull();
  });

  it('speaks Russian', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = await page(aGuestAlbum(), 'ru');
    expect(r.q('download-album')!.textContent!.trim()).toBe('Скачать альбом');
    await r.press();
    await r.answer(ZIP, aZip({ status: 'building', done: 1234, total: 5000 }));
    expect(dialog()!.textContent).toContain('Готовим альбом');
    expect(inDialog('zip-progress')!.textContent!.replace(/\s/g, ' ').trim()).toBe(
      '1 234 из 5 000',
    );
    expect(inDialog('zip-cancel')!.textContent!.trim()).toBe('Отмена');
  });

  it('has no literal text in the template', () => {
    expect(literalText(`${UI}/prepare-zip.dialog.html`)).toBe('');
  });
});
