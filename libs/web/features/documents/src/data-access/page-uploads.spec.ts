import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, UploadHub, provideWebCore } from '@swarm-keeper/web-core';
import { NEVER, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageUploads } from './page-uploads';
import { englishStrings } from './testing';

type Done = Parameters<Parameters<PageUploads['onDone']>[0]>[0];
const file = (name: string) => new File(['x'], name);
const refused = { status: 409, statusText: 'Conflict' };

function setup() {
  const action = new Subject<void>();
  const snack = { open: vi.fn(() => ({ onAction: () => action, afterDismissed: () => NEVER })) };
  const family = signal<{ id: string } | null>({ id: 'f1' });
  TestBed.configureTestingModule({
    providers: [
      ...[provideWebCore(), provideHttpClientTesting(), englishStrings],
      provideTranslocoScope('documents'),
      { provide: MatSnackBar, useValue: snack },
      { provide: AuthService, useValue: { user: signal({ id: 'u' }), activeFamily: family } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const answers: ((ids: (string | null)[]) => void)[] = [];
  const late: ((id: string) => void)[] = [];
  TestBed.inject(UploadHub).requests.subscribe((request) => {
    request.assets?.(new Promise((resolve) => answers.push(resolve)));
    if (request.late) late.push(request.late);
  });
  const uploads = TestBed.inject(PageUploads);
  TestBed.tick();
  const http = TestBed.inject(HttpTestingController);
  const settle = () => vi.advanceTimersByTimeAsync(0);
  /** The document of a picture just uploaded, as its page would read it. */
  const read = async (id: string, status: 'processing' | 'ready' | 404) => {
    const req = http.expectOne(`/api/v1/documents/${id}`);
    if (status === 404)
      req.flush({ code: 'DOCUMENT_NOT_FOUND', params: {} }, { status, statusText: '' });
    else req.flush({ id, status });
    await settle();
  };
  const added = (document: string) =>
    http.expectOne({ method: 'POST', url: `/api/v1/documents/${document}/pages` });
  return { uploads, answers, late, http, snack, action, family, settle, read, added };
}
const FAST = { duration: 6000 };
const UNDO = { duration: 8000 };

describe('PageUploads', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('adds the pages when their previews are there', async () => {
    const { uploads, answers, http, settle, read, added, snack } = setup();
    const done: Done[] = [];
    TestBed.runInInjectionContext(() => uploads.onDone((result) => done.push(result)));
    uploads.add('d1', [file('a.jpg'), file('b.jpg'), file('c.jpg')]);
    expect([...uploads.adding()]).toEqual(['d1']);
    await settle();
    answers[0]!(['a', null, 'c']);
    await settle();
    await read('a', 'processing');
    http.expectNone({ method: 'POST' });
    await vi.advanceTimersByTimeAsync(1000);
    await read('a', 'ready');
    await read('c', 'ready');
    const req = added('d1');
    expect(req.request.body).toEqual({ assetIds: ['a', 'c'] });
    req.flush({ id: 'd1' });
    await settle();
    expect(done).toEqual([{ asked: 'd1', doc: { id: 'd1' } }]);
    expect(uploads.adding().size).toBe(0);
    expect(snack.open).toHaveBeenCalledExactlyOnceWith('2 pages added', 'Undo', UNDO);
  });

  it('adds them after the page was left', async () => {
    const { uploads, answers, settle, read, added, snack } = setup();
    uploads.add('d1', [file('a.jpg')]);
    await settle();
    answers[0]!(['a']);
    await settle();
    await read('a', 'ready');
    added('d1').flush({ id: 'd1' });
    await settle();
    expect(snack.open).toHaveBeenCalledExactlyOnceWith('Page added', 'Undo', UNDO);
  });

  it('finds the document under its new id', async () => {
    const { uploads, answers, settle, read, added } = setup();
    uploads.add('one', [file('a.jpg')]);
    uploads.add('one', [file('b.jpg')]);
    await settle();
    // The second is there first: it still waits for its turn.
    answers[1]!(['b']);
    answers[0]!(['a']);
    await settle();
    await read('a', 'ready');
    added('one').flush({ id: 'whole' });
    await settle();
    expect([...uploads.adding()]).toEqual(['whole']);
    await read('b', 'ready');
    added('whole').flush({ id: 'whole' });
    await settle();

    // And when the page itself has learned of another id, back to the first too.
    uploads.add('whole', [file('c.jpg')]);
    await settle();
    uploads.moved('whole', 'one');
    answers[2]!(['c']);
    await settle();
    await read('c', 'ready');
    added('one');
  });

  it('adds to the document it is asked for, whatever that one was part of before', async () => {
    const { uploads, answers, settle, read, added } = setup();
    // `one` is made a document with a page more, and then taken out of it: `other` is what is left.
    const first = uploads.put('one', ['other']);
    await settle();
    added('one').flush({ id: 'whole' });
    await first;
    uploads.moved('whole', 'other');

    const second = uploads.put('one', ['b']);
    await settle();
    added('one').flush({ id: 'new' });
    await second;
    uploads.add('one', [file('c.jpg')]);
    expect([...uploads.adding()]).toEqual(['one']);
    await settle();
    answers[0]!(['c']);
    await settle();
    await read('c', 'ready');
    added('one');
  });

  it('adds a page that went through later, to the document as it is then', async () => {
    const { uploads, answers, late, settle, read, added, snack } = setup();
    uploads.add('one', [file('a.jpg'), file('b.jpg')]);
    await settle();
    answers[0]!(['a', null]);
    await settle();
    await read('a', 'ready');
    added('one').flush({ id: 'whole' });
    await settle();
    expect(uploads.adding().size).toBe(0);

    late[0]!('b');
    expect([...uploads.adding()]).toEqual(['whole']);
    await settle();
    await read('b', 'ready');
    const req = added('whole');
    expect(req.request.body).toEqual({ assetIds: ['b'] });
    req.flush({ id: 'whole' });
    await settle();
    expect(uploads.adding().size).toBe(0);
    expect(snack.open).toHaveBeenLastCalledWith('Page added', 'Undo', UNDO);
  });

  it('adds nothing later to a document of another account', async () => {
    const { uploads, answers, late, http, settle, family } = setup();
    uploads.add('one', [file('a.jpg')]);
    await settle();
    answers[0]!([null]);
    await settle();
    family.set({ id: 'f2' });
    TestBed.tick();
    late[0]!('a');
    await settle();
    http.expectNone(() => true);
    expect(uploads.adding().size).toBe(0);
  });

  it('says when a picture is in a document already', async () => {
    const { uploads, answers, settle, read, added, snack } = setup();
    const refuse = (id: string) => ({ code: 'PAGE_NOT_SUPPORTED', params: { id } });
    uploads.add('d1', [file('a.jpg'), file('b.jpg')]);
    await settle();
    answers[0]!(['a', 'b']);
    await settle();
    await read('a', 'ready');
    await read('b', 'ready');
    added('d1').flush(refuse('a'), refused);
    await settle();
    const again = added('d1');
    expect(again.request.body).toEqual({ assetIds: ['b'] });
    again.flush({ id: 'd1' });
    await settle();
    expect(snack.open).toHaveBeenLastCalledWith(
      'Added: 1. Not added: 1, in a document already or not a picture',
      'Undo',
      UNDO,
    );

    const alone = uploads.put('d1', ['a']);
    await settle();
    added('d1').flush(refuse('a'), refused);
    await alone;
    expect(snack.open).toHaveBeenLastCalledWith(
      "It can't be a page: it is in a document already, or it is not a picture",
      undefined,
      FAST,
    );
  });

  it('tells why nothing was added', async () => {
    const { uploads, settle, added, snack } = setup();
    const done: Done[] = [];
    TestBed.runInInjectionContext(() => uploads.onDone((result) => done.push(result)));
    const full = uploads.put('d1', ['a']);
    await settle();
    added('d1').flush({ code: 'TOO_MANY_PAGES', params: { max: 100 } }, refused);
    await full;
    expect(done).toEqual([{ asked: 'd1', doc: null, error: 'TOO_MANY_PAGES' }]);
    expect(snack.open).toHaveBeenCalledWith('A document has 100 pages at most', undefined, FAST);
  });

  it('makes a photo there already a page, with Undo', async () => {
    const { uploads, answers, http, settle, read, added, action } = setup();
    const done: Done[] = [];
    TestBed.runInInjectionContext(() => uploads.onDone((result) => done.push(result)));
    uploads.add('one', [file('a.jpg')]);
    await settle();
    answers[0]!(['photo']);
    await settle();
    // A photo is no document: it has its preview, or the server says that it has not.
    await read('photo', 404);
    added('one').flush({ id: 'whole' });
    await settle();
    action.next();
    await settle();
    http
      .expectOne({ method: 'DELETE', url: '/api/v1/documents/whole/pages/photo' })
      .flush({ id: 'one' });
    await settle();
    expect(done.at(-1)).toEqual({ asked: 'whole', doc: { id: 'one' } });
  });

  it('forgets what waits when the account changes', async () => {
    const { uploads, answers, http, settle, family, snack } = setup();
    uploads.add('d1', [file('a.jpg')]);
    await settle();
    family.set({ id: 'f2' });
    TestBed.tick();
    expect(uploads.adding().size).toBe(0);
    answers[0]!(['a']);
    await settle();
    http.expectNone(() => true);
    expect(snack.open).not.toHaveBeenCalled();
  });
});
