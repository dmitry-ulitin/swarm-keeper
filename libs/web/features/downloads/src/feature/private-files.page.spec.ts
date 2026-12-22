import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type DepartedFiles, POLL_MS } from '../data-access';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { exported } from '../data-access/testing';
import { PrivateFilesPage } from './private-files.page';
import { FEATURE, fileLoader, literalText } from './testing';

const URL_ = '/api/v1/departed/f1';
const files = (change: Partial<DepartedFiles> = {}): DepartedFiles => ({
  familyName: 'Ивановы',
  items: 1204,
  bytes: 25_000_000_000,
  parts: 3,
  eraseAt: '2027-01-21T23:30:00.000Z',
  export: null,
  ...change,
});
const mine = (change: Parameters<typeof exported>[1]) =>
  exported('p', { kind: 'departed', total: 1204, ...change });

async function render(o: { answer?: DepartedFiles | number; lang?: 'en' | 'ru' } = {}) {
  TestBed.resetTestingModule();
  vi.useFakeTimers();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('downloads'),
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { paramMap: convertToParamMap({ familyId: 'f1' }) } },
      },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(PrivateFilesPage);
  const settle = async () => {
    for (let k = 0; k < 3; k++) {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  const answer = async (body: DepartedFiles | number) => {
    const req = http.expectOne(URL_);
    if (typeof body === 'number') req.flush({ code: 'X' }, { status: body, statusText: 'No' });
    else req.flush(body);
    await settle();
  };
  TestBed.tick();
  await answer(o.answer ?? files());
  const el = fixture.nativeElement as HTMLElement;
  const hook = (name: string) => el.querySelector<HTMLElement>(`[data-test="${name}"]`);
  const text = () => el.textContent!.replace(/\s+/g, ' ');
  return { el, http, hook, text, settle, answer };
}

describe('PrivateFilesPage', () => {
  afterEach(() => vi.useRealTimers());

  it('says whose files, how many and until when, on the same day as the email', async () => {
    const { text, hook } = await render();
    expect(text()).toContain('From the family “Ивановы”');
    expect(text()).toContain('1,204 files · 25 GB · 3 parts');
    expect(text()).toContain('They will be erased on January 21, 2027.');
    expect(hook('private-prepare')).not.toBeNull();
  });

  it('prepares the archive, follows it and lists the parts', async () => {
    const { http, hook, text, settle, answer, el } = await render();
    hook('private-prepare')!.click();
    http
      .expectOne({ method: 'POST', url: `${URL_}/export` })
      .flush(mine({ status: 'queued' }), { status: 201, statusText: 'Created' });
    await settle();
    await answer(files({ export: mine({ status: 'queued' }) }));
    expect(text()).toContain('Waiting in line');
    expect(hook('private-prepare')).toBeNull();

    await vi.advanceTimersByTimeAsync(POLL_MS);
    TestBed.tick();
    await answer(files({ export: mine({ status: 'building', done: 1100 }) }));
    expect(text()).toContain('Preparing… 1,100 of 1,204');

    await vi.advanceTimersByTimeAsync(POLL_MS);
    TestBed.tick();
    await answer(
      files({
        export: mine({
          status: 'ready',
          expiresAt: '2027-01-21T23:30:00.000Z',
          parts: [{ number: 1, size: 10, status: 'ready' }],
        }),
      }),
    );
    // The same UTC day as the erase date, wherever the reader is.
    expect(text()).toContain('Ready until Jan 21, 2027');
    expect(el.querySelector('[data-test="export-part"]')?.getAttribute('href')).toBe(
      `${URL_}/export/parts/1/file`,
    );
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    TestBed.tick();
    http.expectNone(URL_);
  });

  it('cancels one being prepared', async () => {
    const { http, hook, settle, answer } = await render({
      answer: files({ export: mine({ status: 'building' }) }),
    });
    hook('private-cancel')!.click();
    http
      .expectOne({ method: 'DELETE', url: `${URL_}/export` })
      .flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    await answer(files());
    expect(hook('private-prepare')).not.toBeNull();
  });

  it('a failed one says so and may be asked for again', async () => {
    const { hook, text } = await render({ answer: files({ export: mine({ status: 'failed' }) }) });
    expect(text()).toContain('Could not be prepared');
    expect(hook('private-prepare')).not.toBeNull();
  });

  it('says when it could not start', async () => {
    const { http, hook, settle, answer } = await render();
    hook('private-prepare')!.click();
    http.expectOne(`${URL_}/export`).flush({ code: 'X' }, { status: 500, statusText: 'No' });
    await settle();
    await answer(files());
    expect(hook('private-start-error')?.textContent).toContain('Could not start. Try again.');
  });

  it('nothing left is an empty page, in Russian too', async () => {
    const { hook } = await render({ answer: 404, lang: 'ru' });
    expect(hook('private-empty')?.textContent).toContain('Здесь нечего скачивать.');
    expect(hook('private-error')).toBeNull();
  });

  it('another error can be retried', async () => {
    const { hook, answer, text } = await render({ answer: 500 });
    expect(hook('private-empty')).toBeNull();
    hook('private-retry')!.click();
    TestBed.tick();
    await answer(files());
    expect(text()).toContain('Ивановы');
  });

  it('keeps the page and goes on asking after a failed poll, but not once the files are gone', async () => {
    const { hook, text, answer, http } = await render({
      answer: files({ export: mine({ status: 'building', done: 7 }) }),
    });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    TestBed.tick();
    await answer(502);
    expect(hook('private-error')).toBeNull();
    expect(text()).toContain('Preparing… 7 of 1,204');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    TestBed.tick();
    await answer(404);
    expect(hook('private-empty')).not.toBeNull();
    expect(hook('private-files')).toBeNull();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    TestBed.tick();
    http.expectNone(URL_);
  });

  it('holds no literal text', () => {
    expect(literalText(`${FEATURE}/private-files.page.html`)).toBe('');
  });
});
