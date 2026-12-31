import { BreakpointObserver } from '@angular/cdk/layout';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FaceGroupPage, Person } from '../data-access';
import { NewFacesPage } from './new-faces.page';
import {
  FEATURE,
  MEMBER,
  UI,
  VIEWER,
  facePage,
  faces,
  fileLoader,
  group,
  literalText,
  person,
} from './testing';

const NAMES = 'face:name';
const CAN = [...MEMBER, NAMES, 'face:delete'];
const T1 = '2026-12-27T10:00:00.000Z';
const T2 = '2026-12-27T10:05:00.000Z';
const VALYA = group('valya', 38, 'Бабушка Валя');
const LYOSHA = group('lyosha', 4, 'Лёша');
const NOBODY = group('n1', 214);
const OTHER = group('n2', 5);
const ALL = facePage([VALYA, LYOSHA, NOBODY, OTHER], { rare: 2 });

const URL = '/api/v1/faces';
const LIST = `${URL}/groups`;
const AGAIN = `${LIST}?limit=100`;
const gone = { code: 'FACES_GONE', params: {} };

interface Options {
  page?: FaceGroupPage;
  people?: Person[];
  permissions?: string[];
  person?: string;
  lang?: 'en' | 'ru';
  narrow?: boolean;
}

/** Time is faked: what the page does by itself happens only when a test lets time pass. */
async function render(o: Options = {}) {
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      provideRouter([{ path: '**', children: [] }]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('people'),
      {
        provide: AuthService,
        useValue: { permissions: () => o.permissions ?? CAN, personal: () => false },
      },
      {
        provide: BreakpointObserver,
        useValue: { observe: () => of({ matches: o.narrow ?? false, breakpoints: {} }) },
      },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(NewFacesPage);
  if (o.person) fixture.componentRef.setInput('person', o.person);
  document.body.append(fixture.nativeElement);
  const el = fixture.nativeElement as HTMLElement;
  const pass = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
  };
  /** Lets everything happen that takes no time. */
  const settle = async () => {
    for (let i = 0; i < 3; i++) await pass(1);
  };
  await settle();
  const first = o.person ? `${LIST}?person=${o.person}` : LIST;
  if (o.page !== undefined || !o.person) http.expectOne(first).flush(o.page ?? ALL);
  http.expectOne('/api/v1/people').flush({
    people: o.people ?? [person('valya', 'Бабушка Валя'), person('lyosha', 'Лёша')],
  });
  await settle();

  const q = (name: string, within: ParentNode = el) =>
    within.querySelector<HTMLElement>(`[data-test="${name}"]`);
  const all = (name: string, within: ParentNode = el) => [
    ...within.querySelectorAll<HTMLElement>(`[data-test="${name}"]`),
  ];
  const rows = () => all('faces-row');
  const text = (node: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const asks = () => rows().map((row) => text(row.querySelector('.question')));
  const click = async (node: Element | null) => {
    if (!node) throw new Error('nothing to press');
    (node as HTMLElement).focus();
    (node as HTMLElement).click();
    await settle();
  };
  const type = async (row: HTMLElement, value: string) => {
    const field = q('pick-input', row) as HTMLInputElement;
    field.focus();
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    return field;
  };
  const enter = async (field: HTMLElement, init: KeyboardEventInit = {}) => {
    const event = { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true, ...init };
    field.dispatchEvent(new KeyboardEvent('keydown', event));
    await settle();
  };
  /** Asks for the list of the field in use. */
  const down = async () => {
    const init = { key: 'ArrowDown', keyCode: 40, bubbles: true, cancelable: true };
    focused().dispatchEvent(new KeyboardEvent('keydown', init));
    await settle();
  };
  const post = (what: string) => http.expectOne({ method: 'POST', url: `${URL}/${what}` });
  const answer = async (what: string, body: object) => {
    const request = post(what);
    request.flush(body);
    await settle();
    return request.request.body as unknown;
  };
  const fail = async (what: string, body: object, status = 409) => {
    post(what).flush(body, { status, statusText: 'x' });
    await settle();
  };
  const snack = () => text(document.querySelector('mat-snack-bar-container .mdc-snackbar__label'));
  const undo = async () => {
    document.querySelector<HTMLElement>('mat-snack-bar-container button')!.click();
    await pass(500);
  };
  const focused = () => document.activeElement as HTMLElement;
  /** Who is offered under the field in use. */
  const options = () => {
    const list = document.getElementById(focused().getAttribute('aria-controls') ?? '');
    return all('pick-option', list ?? undefined).map((o) => text(o.querySelector('.name')));
  };
  return {
    ...{ el, http, fixture, pass, settle, q, all, rows, text, asks, click, type, enter, post },
    ...{ answer, fail, snack, undo, focused, options, down },
  };
}

const named = (id: string, name: string, count: number, actionId = 'a1') => ({
  ...{ actionId, count },
  person: { id, name },
});

describe('NewFacesPage', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Element.prototype.scrollIntoView ??= () => undefined;
    vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined);
  });
  afterEach(() => {
    TestBed.inject(MatSnackBar).dismiss();
    TestBed.inject(MatDialog).closeAll();
    TestBed.resetTestingModule();
    document.querySelectorAll('.cdk-overlay-container').forEach((o) => o.remove());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('a row', () => {
    it('asks about a suggestion with Yes and No, and about nameless faces with a field', async () => {
      const { rows, asks, q, text, el } = await render();
      expect(asks()).toEqual([
        'Is this Бабушка Валя? 38 photos',
        'Is this Лёша? 4 photos',
        'Who is this? 214 photos',
        'Who is this? 5 photos',
      ]);
      const [valya, , nobody] = rows();
      expect(text(q('faces-yes', valya))).toBe('Yes, 38 photos');
      expect(text(q('faces-no', valya))).toBe('No');
      expect(q('pick-input', valya)).toBeNull();
      expect(q('faces-delete', valya)).toBeNull();
      expect(q('faces-yes', nobody)).toBeNull();
      expect(q('pick-input', nobody)?.getAttribute('aria-label')).toBe('Who is this?');
      expect((q('pick-input', nobody) as HTMLInputElement).placeholder).toBe('Name');
      expect(text(q('faces-name', nobody))).toBe('Name');
      expect(text(q('faces-delete', nobody))).toBe('Delete');
      expect(text(q('faces-left'))).toBe('4 groups left');
      expect([...el.querySelectorAll('h2')].map(text)).toEqual([
        'Confirm',
        'Name',
        'Rare faces (2)',
      ]);
    });

    it('a viewer names and refuses, but does not delete', async () => {
      const { all } = await render({ permissions: [...VIEWER, NAMES] });
      expect(all('faces-delete')).toEqual([]);
      expect(all('faces-name')).toHaveLength(2);
      expect(all('faces-no')).toHaveLength(2);
    });

    it('shows the best faces and how many more there are; all when they fit', async () => {
      const { rows, all, q, text } = await render();
      const [valya, lyosha] = rows();
      expect(all('faces-face', valya)).toHaveLength(5);
      expect(text(q('faces-more', valya))).toBe('+33');
      expect(q('faces-more', valya)?.getAttribute('aria-label')).toBe('Show all: 38');
      expect(all('faces-face', lyosha)).toHaveLength(4);
      expect(q('faces-more', lyosha)).toBeNull();
      const picture = valya!.querySelector('img')!;
      expect(picture.getAttribute('src')).toBe('/api/v1/faces/valya-1/picture?v=3');
      expect(picture.getAttribute('loading')).toBe('lazy');
    });

    it('has one place fewer on a phone', async () => {
      const { rows, all, q, text } = await render({ narrow: true });
      expect(all('faces-face', rows()[0])).toHaveLength(4);
      expect(text(q('faces-more', rows()[0]))).toBe('+34');
      expect(all('faces-face', rows()[3])).toHaveLength(5);
    });

    it('a pressed face is out: fewer on Yes, and not among those named', async () => {
      const { rows, all, q, text, click, answer } = await render();
      const lyosha = rows()[1]!;
      const [one, two] = all('faces-face', lyosha);
      expect(one!.getAttribute('aria-pressed')).toBe('false');
      expect(one!.title).toBe('Not this person');
      await click(one!);
      await click(two!);
      await click(two!);
      expect(all('faces-face', lyosha).map((f) => f.getAttribute('aria-pressed'))).toEqual([
        'true',
        ...['false', 'false', 'false'],
      ]);
      expect(one!.title).toBe('Put back');
      expect(text(q('faces-yes', lyosha))).toBe('Yes, 3 photos');
      await click(q('faces-yes', lyosha));
      expect(await answer('name', named('lyosha', 'Лёша', 3))).toEqual({
        ...{ group: 'p:lyosha', asOf: T1, except: ['lyosha-1'], personId: 'lyosha' },
      });
    });

    it('with every face out there is nobody to say yes to, to name or to delete', async () => {
      const page = facePage([group('p', 2, 'Лёша'), group('n', 3)]);
      const { rows, all, q, click, type, enter, http } = await render({ page });
      for (const row of rows()) for (const face of all('faces-face', row)) await click(face);
      const [suggested, nameless] = rows();
      const off = (name: string, row: HTMLElement) => (q(name, row) as HTMLButtonElement).disabled;
      expect(off('faces-yes', suggested!)).toBe(true);
      expect(off('faces-no', suggested!)).toBe(false);
      expect(off('faces-name', nameless!)).toBe(true);
      expect(off('faces-delete', nameless!)).toBe(true);
      await enter(await type(nameless!, 'Оля'));
      http.expectNone(`${URL}/name`);
    });

    it('its faces are one tab stop, and arrows go between them', async () => {
      const { rows, all, focused } = await render();
      const cells = all('faces-face', rows()[0]);
      expect(cells.map((face) => face.tabIndex)).toEqual([0, -1, -1, -1, -1]);
      cells[0]!.focus();
      const press = (key: string) =>
        focused().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      press('ArrowRight');
      press('ArrowRight');
      expect(focused()).toBe(cells[2]);
      press('ArrowLeft');
      expect(focused()).toBe(cells[1]);
    });
  });

  describe('an answer', () => {
    it('takes the row away at once, says who and how many, and can be undone', async () => {
      const { rows, asks, q, text, click, answer, snack, undo, http, settle, pass } =
        await render();
      await click(q('faces-yes', rows()[0]));
      expect(asks()[0]).toBe('Is this Лёша? 4 photos');
      expect(text(q('faces-left'))).toBe('3 groups left');
      expect(await answer('name', named('valya', 'Бабушка Валя', 38))).toEqual({
        ...{ group: 'p:valya', asOf: T1, personId: 'valya' },
      });
      expect(snack()).toBe('Бабушка Валя: 38 photos');
      await undo();
      http.expectOne({ method: 'POST', url: `${URL}/actions/a1/undo` }).flush(null);
      await settle();
      expect(asks()[0]).toBe('Is this Бабушка Валя? 38 photos');
      expect(asks()).toHaveLength(4);
      expect(text(q('faces-left'))).toBe('4 groups left');
      await pass(9000);
      expect(snack()).toBeNull();
    });

    it('Undo is there for eight seconds', async () => {
      const { rows, q, click, answer, snack, pass } = await render();
      await click(q('faces-delete', rows()[3]));
      expect(await answer('delete', { actionId: 'a2', count: 5, person: null })).toEqual({
        ...{ group: 'g:n2', asOf: T1 },
      });
      await pass(7900);
      expect(snack()).toBe('5 faces deleted');
      await pass(1000);
      expect(snack()).toBeNull();
    });

    it('a failure brings the row back to its place, and says so', async () => {
      const { rows, asks, q, text, click, fail, snack } = await render();
      await click(q('faces-yes', rows()[1]));
      expect(asks()).toHaveLength(3);
      await fail('name', {}, 500);
      expect(asks()[1]).toBe('Is this Лёша? 4 photos');
      expect(text(q('faces-left'))).toBe('4 groups left');
      expect(snack()).toBe('Something went wrong. Try again');
    });

    it('a name that failed to be given is still in the field', async () => {
      const { rows, q, type, enter, fail, answer } = await render();
      await enter(await type(rows()[3]!, 'Тётя Оля'));
      expect(rows()).toHaveLength(3);
      await fail('name', {}, 500);
      const field = q('pick-input', rows()[3]) as HTMLInputElement;
      expect(field.value).toBe('Тётя Оля');
      await enter(field);
      expect(await answer('name', named('olya', 'Тётя Оля', 5))).toEqual({
        ...{ group: 'g:n2', asOf: T1, name: 'Тётя Оля' },
      });
    });

    it('about faces somebody sorted out already: the row goes, and it says so', async () => {
      const { rows, asks, q, text, click, fail, snack } = await render();
      await click(q('faces-yes', rows()[0]));
      await fail('name', gone);
      expect(asks()).toHaveLength(3);
      expect(text(q('faces-left'))).toBe('3 groups left');
      expect(snack()).toBe('Somebody has already sorted these out.');
    });

    it('No asks in the same row who it is, with the same faces and the key answered', async () => {
      const { rows, asks, all, q, click, answer, snack, type, enter, focused } = await render();
      const row = rows()[1]!;
      await click(all('faces-face', row)[1]!);
      await click(q('faces-no', row));
      expect(rows()[1]).toBe(row);
      expect(asks()[1]).toBe('Who is this? 3 photos');
      expect(focused()).toBe(q('pick-input', row));
      const refused = { ...named('lyosha', 'Лёша', 4), key: 'g:new', asOf: T2 };
      expect(await answer('refuse', refused)).toEqual({
        ...{ group: 'p:lyosha', asOf: T1, personId: 'lyosha' },
      });
      expect(snack()).toBe('This is not Лёша');
      expect(asks()[1]).toBe('Who is this? 3 photos');
      expect(all('faces-face', row)).toHaveLength(4);
      await enter(await type(row, 'Оля'));
      expect(await answer('name', named('olya', 'Оля', 3))).toEqual({
        ...{ group: 'g:new', asOf: T2, except: ['lyosha-2'], name: 'Оля' },
      });
    });

    it('a name given before No is answered waits for it', async () => {
      const { rows, q, click, type, enter, http, answer } = await render();
      await click(q('faces-no', rows()[0]));
      await enter(await type(rows()[0]!, 'Оля'));
      expect(rows()).toHaveLength(3);
      http.expectNone(`${URL}/name`);
      await answer('refuse', { ...named('valya', 'Бабушка Валя', 38), key: 'g:new', asOf: T2 });
      expect(await answer('name', named('olya', 'Оля', 38))).toMatchObject({ group: 'g:new' });
    });

    it('No can be undone, and a failed No asks again', async () => {
      const { rows, asks, q, click, answer, fail, undo, http, settle } = await render();
      await click(q('faces-no', rows()[0]));
      await fail('refuse', {}, 500);
      expect(asks()[0]).toBe('Is this Бабушка Валя? 38 photos');
      await click(q('faces-no', rows()[0]));
      await answer('refuse', { ...named('valya', 'Бабушка Валя', 38), key: 'g:new', asOf: T2 });
      await undo();
      http.expectOne(`${URL}/actions/a1/undo`).flush(null);
      await settle();
      expect(asks()[0]).toBe('Is this Бабушка Валя? 38 photos');
      await click(q('faces-yes', rows()[0]));
      expect(await answer('name', named('valya', 'Бабушка Валя', 38))).toMatchObject({
        ...{ group: 'p:valya', asOf: T1 },
      });
    });

    it('leads to the next row, and after the last one to the heading', async () => {
      const page = facePage([VALYA, NOBODY, OTHER]);
      const { rows, el, q, click, focused } = await render({ page });
      await click(q('faces-yes', rows()[0]));
      expect(focused()).toBe(q('pick-input', rows()[0]));
      await click(q('faces-delete', rows()[0]));
      expect(focused()).toBe(q('pick-input', rows()[0]));
      await click(q('faces-delete', rows()[0]));
      expect(rows()).toHaveLength(0);
      expect(focused()).toBe(el.querySelector('h1'));
    });

    it('a finger is led to the question: a field would bring up the keyboard', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
      try {
        const page = facePage([VALYA, NOBODY, OTHER]);
        const { rows, q, click, type, enter, focused } = await render({ page });
        await click(q('faces-yes', rows()[0]));
        expect(focused()).toBe(rows()[0]!.querySelector('.question'));
        // The keyboard is up already.
        await enter(await type(rows()[0]!, 'Оля'));
        expect(focused()).toBe(q('pick-input', rows()[0]));
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('a double press or a key held down answers once', async () => {
      const { rows, q, settle, focused } = await render();
      const twice = new MouseEvent('click', { detail: 2, bubbles: true });
      q('faces-yes', rows()[0])!.dispatchEvent(twice);
      await settle();
      expect(rows()).toHaveLength(4);
      q('faces-yes', rows()[0])!.focus();
      const init = { key: 'Enter', bubbles: true, cancelable: true };
      const held = new KeyboardEvent('keydown', { ...init, repeat: true });
      focused().dispatchEvent(held);
      expect(held.defaultPrevented).toBe(true);
      const once = new KeyboardEvent('keydown', init);
      focused().dispatchEvent(once);
      expect(once.defaultPrevented).toBe(false);
    });

    it('somebody just added is offered in the next row, and no more once undone', async () => {
      const { rows, q, type, enter, answer, undo, http, settle, focused, options, down } =
        await render();
      await enter(await type(rows()[2]!, 'Тётя Оля'));
      await answer('name', named('olya', 'Тётя Оля', 214));
      expect(focused()).toBe(q('pick-input', rows()[2]));
      // The list would lie over the row: it waits to be asked for.
      expect(focused().getAttribute('aria-expanded')).toBe('false');
      await down();
      expect(options()).toEqual(['Тётя Оля', 'Бабушка Валя', 'Лёша']);
      await undo();
      http.expectOne(`${URL}/actions/a1/undo`).flush(null);
      await settle();
      // The name is there to be corrected.
      const field = q('pick-input', rows()[2]) as HTMLInputElement;
      expect(field.value).toBe('Тётя Оля');
      await type(rows()[2]!, '');
      expect(options()).toEqual(['Бабушка Валя', 'Лёша']);
    });

    it('can be undone after leaving the page, and nothing is asked for any more', async () => {
      const { rows, q, click, answer, undo, snack, http, pass, fixture } = await render();
      await click(q('faces-yes', rows()[0]));
      await answer('name', named('valya', 'Бабушка Валя', 38));
      fixture.destroy();
      await undo();
      http.expectOne(`${URL}/actions/a1/undo`).flush(null);
      await pass(500);
      expect(snack()).toBeNull();
      await pass(60_000);
      http.expectNone(AGAIN);
    });

    it('can be undone after going on to all new faces', async () => {
      const page = facePage([VALYA]);
      const { rows, asks, q, text, click, answer, undo, http, settle, fixture } = await render({
        ...{ person: 'valya', page },
      });
      await click(q('faces-yes', rows()[0]));
      await answer('name', named('valya', 'Бабушка Валя', 38));
      fixture.componentRef.setInput('person', undefined);
      await settle();
      http.expectOne(LIST).flush(facePage([group('oleg', 50, 'Олег'), LYOSHA, NOBODY]));
      http.expectOne('/api/v1/people').flush({ people: [] });
      await settle();
      await undo();
      http.expectOne(`${URL}/actions/a1/undo`).flush(null);
      await settle();
      expect(asks()).toEqual([
        'Is this Олег? 50 photos',
        'Is this Бабушка Валя? 38 photos',
        'Is this Лёша? 4 photos',
        'Who is this? 214 photos',
      ]);
      expect(text(q('faces-left'))).toBe('4 groups left');
    });

    it('an Undo that did not get through can be tried again', async () => {
      const { rows, asks, q, click, answer, undo, snack, http, pass, settle } = await render();
      await click(q('faces-yes', rows()[0]));
      await answer('name', named('valya', 'Бабушка Валя', 38));
      await undo();
      const url = `${URL}/actions/a1/undo`;
      http.expectOne(url).flush({}, { status: 500, statusText: 'x' });
      await pass(500);
      expect(snack()).toBe("Couldn't undo this.");
      await undo();
      http.expectOne(url).flush(null);
      await settle();
      expect(asks()[0]).toBe('Is this Бабушка Валя? 38 photos');
    });

    it('one that is too late is not offered again', async () => {
      const { rows, q, click, answer, undo, snack, http, pass } = await render();
      await click(q('faces-yes', rows()[0]));
      await answer('name', named('valya', 'Бабушка Валя', 38));
      await undo();
      http
        .expectOne(`${URL}/actions/a1/undo`)
        .flush({ code: 'NOT_FOUND', params: {} }, { status: 404, statusText: 'x' });
      await pass(500);
      expect(snack()).toBe("Couldn't undo this.");
      expect(document.querySelector('mat-snack-bar-container button')).toBeNull();
    });

    it('No to faces that are gone leads on to the next row', async () => {
      const { rows, q, click, fail, focused } = await render();
      await click(q('faces-no', rows()[1]));
      await fail('refuse', gone);
      expect(rows()).toHaveLength(3);
      expect(focused()).toBe(q('pick-input', rows()[1]));
    });

    it('people do not change under somebody choosing one', async () => {
      const { rows, type, enter, answer, options, down } = await render();
      await enter(await type(rows()[2]!, 'Тётя Оля'));
      await down();
      await answer('name', named('olya', 'Тётя Оля', 214));
      expect(options()).toEqual(['Бабушка Валя', 'Лёша']);
    });
  });

  describe('an open group', () => {
    const FACES = `${LIST}/g%3An1/faces`;

    it('shows all its faces in place, a hundred at a time, and folds', async () => {
      const near: (() => void)[] = [];
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(seen: (entries: object[]) => void) {
            near.push(() => seen([{ isIntersecting: true }]));
          }
          observe = () => undefined;
          disconnect = () => undefined;
        },
      );
      try {
        const { rows, all, q, text, click, http, settle, focused } = await render();
        const row = rows()[2]!;
        await click(q('faces-more', row));
        expect(all('faces-face', row)).toHaveLength(5);
        http.expectOne(FACES).flush({ faces: faces('n1', 1, 100), nextCursor: 'c1' });
        await settle();
        expect(rows()[2]).toBe(row);
        expect(all('faces-face', row)).toHaveLength(100);
        expect(q('faces-more', row)).toBeNull();
        expect(focused().dataset['id']).toBe('n1-6');
        near.at(-1)!();
        await settle();
        http
          .expectOne(`${FACES}?cursor=c1`)
          .flush({ faces: faces('n1', 101, 200), nextCursor: null });
        await settle();
        expect(all('faces-face', row)).toHaveLength(200);
        await click(q('faces-fold', row));
        expect(all('faces-face', row)).toHaveLength(5);
        expect(text(q('faces-more', row))).toBe('+209');
        expect(focused()).toBe(q('faces-more', row));
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('folded while its next faces load, stays folded', async () => {
      const near: (() => void)[] = [];
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(seen: (entries: object[]) => void) {
            near.push(() => seen([{ isIntersecting: true }]));
          }
          observe = () => undefined;
          disconnect = () => undefined;
        },
      );
      try {
        const { rows, all, q, click, http, settle, snack } = await render();
        const row = rows()[2]!;
        await click(q('faces-more', row));
        http.expectOne(FACES).flush({ faces: faces('n1', 1, 100), nextCursor: 'c1' });
        await settle();
        near.at(-1)!();
        await settle();
        await click(q('faces-fold', row));
        const page = { faces: faces('n1', 101, 200), nextCursor: null };
        http.expectOne(`${FACES}?cursor=c1`).flush(page);
        await settle();
        expect(all('faces-face', row)).toHaveLength(5);
        // It opens again as at first.
        await click(q('faces-more', row));
        http.expectOne(FACES).flush({ faces: faces('n1', 1, 100), nextCursor: 'c1' });
        await settle();
        expect(all('faces-face', row)).toHaveLength(100);
        expect(snack()).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it.each(['before', 'after'])(
      'answered while its faces load, can be opened after Undo (they come %s it)',
      async (when) => {
        const { rows, all, q, click, http, settle, answer, undo } = await render();
        await click(q('faces-more', rows()[2]));
        const late = http.expectOne(FACES);
        const page = { faces: faces('n1', 1, 100), nextCursor: 'c1' };
        await click(q('faces-delete', rows()[2]));
        await answer('delete', { actionId: 'a1', count: 214, person: null });
        if (when === 'before') late.flush(page);
        await undo();
        http.expectOne(`${URL}/actions/a1/undo`).flush(null);
        await settle();
        if (when === 'after') late.flush(page);
        await settle();
        expect(all('faces-face', rows()[2])).toHaveLength(5);
        await click(q('faces-more', rows()[2]));
        http.expectOne(FACES).flush(page);
        await settle();
        expect(all('faces-face', rows()[2])).toHaveLength(100);
      },
    );

    it('that is not there any more leads on to the next row', async () => {
      const { rows, q, click, http, settle, focused } = await render();
      await click(q('faces-more', rows()[2]));
      const none = { status: 404, statusText: 'x' };
      http.expectOne(FACES).flush({ code: 'NOT_FOUND', params: {} }, none);
      await settle();
      expect(rows()).toHaveLength(3);
      expect(focused()).toBe(q('pick-input', rows()[2]));
    });

    it('stays folded when its faces do not come, and goes when there are none left', async () => {
      const { rows, q, click, http, settle, snack, pass } = await render();
      await click(q('faces-more', rows()[2]));
      http.expectOne(FACES).flush({}, { status: 500, statusText: 'x' });
      await settle();
      expect(snack()).toBe("Couldn't load the rest.");
      await click(q('faces-more', rows()[2]));
      http
        .expectOne(FACES)
        .flush({ code: 'NOT_FOUND', params: {} }, { status: 404, statusText: 'x' });
      // The last message goes first.
      await pass(500);
      expect(rows()).toHaveLength(3);
      expect(snack()).toBe('Somebody has already sorted these out.');
    });
  });

  describe('rare faces', () => {
    it('are folded, asked for when opened, and are answered like the others', async () => {
      const { rows, asks, q, text, click, http, settle, answer } = await render();
      expect(q('faces-rare')?.getAttribute('aria-expanded')).toBe('false');
      await click(q('faces-rare'));
      http
        .expectOne(`${LIST}?rare=true`)
        .flush(facePage([group('r1', 2), group('r2', 1)], { asOf: T2, rare: 2 }));
      await settle();
      expect(q('faces-rare')?.getAttribute('aria-expanded')).toBe('true');
      expect(asks().slice(4)).toEqual(['Who is this? 2 photos', 'Who is this? 1 photo']);
      await click(q('faces-delete', rows()[4]));
      expect(await answer('delete', { actionId: 'a', count: 2, person: null })).toEqual({
        ...{ group: 'g:r1', asOf: T2 },
      });
      expect(text(q('faces-rare'))).toBe('Rare faces (1)');
      expect(text(q('faces-left'))).toBe('4 groups left');
      await click(q('faces-rare'));
      expect(rows()).toHaveLength(4);
      await click(q('faces-rare'));
      http.expectNone(`${LIST}?rare=true`);
      expect(rows()).toHaveLength(5);
    });
  });

  describe('when there is little to show', () => {
    it('says that every face is sorted out', async () => {
      const { q, text } = await render({ page: facePage([]) });
      expect(text(q('faces-empty'))).toBe(
        'Every face is sorted out. New ones appear after an upload.',
      );
      for (const hook of ['faces-waiting', 'faces-left', 'faces-rare']) expect(q(hook)).toBeNull();
    });

    it('does not say so while photos are being looked at', async () => {
      const { q, text } = await render({ page: facePage([], { waiting: 3 }) });
      expect(text(q('faces-waiting'))).toBe('3 photos are still being looked at.');
      expect(q('faces-empty')).toBeNull();
      TestBed.resetTestingModule();
      const ru = await render({ page: { ...ALL, waiting: 21 }, lang: 'ru' });
      expect(text(ru.q('faces-waiting'))).toBe('Ещё 21 фотография просматривается.');
      expect(text(ru.q('faces-left'))).toBe('Осталось 4 группы');
    });

    it('nor while there are groups that did not come yet', async () => {
      const { q, text, click } = await render({ page: facePage([OTHER], { total: 31 }) });
      await click(q('faces-delete'));
      expect(text(q('faces-left'))).toBe('30 groups left');
      expect(q('faces-empty')).toBeNull();
    });

    it('nor while there are rare ones', async () => {
      const { el, q } = await render({ page: facePage([], { rare: 2 }) });
      expect(q('faces-empty')).toBeNull();
      expect(el.textContent).toContain('Only rare faces are left');
      expect(q('faces-rare')).not.toBeNull();
    });

    it('a list that did not load can be asked for again', async () => {
      const { q, http, settle, rows } = await render({ person: 'valya' });
      const url = `${LIST}?person=valya`;
      http.expectOne(url).flush({}, { status: 500, statusText: 'x' });
      await settle();
      expect(q('faces-error')?.textContent).toContain("Couldn't load the new faces.");
      expect(q('faces-no-similar')).toBeNull();
      q('faces-retry')!.click();
      await settle();
      http.expectOne(url).flush(facePage([VALYA]));
      await settle();
      expect(rows()).toHaveLength(1);
    });
  });

  it('from a card: only that suggestion, a way to all, and back to the card', async () => {
    const { rows, q, click, answer } = await render({
      person: 'valya',
      page: facePage([VALYA], { rare: 2 }),
    });
    expect(rows()).toHaveLength(1);
    expect(q('faces-all')?.getAttribute('href')).toBe('/people/faces');
    expect(q('faces-back')?.getAttribute('href')).toBe('/people/valya');
    expect(q('faces-rare')).toBeNull();
    expect(q('faces-left')).toBeNull();
    await click(q('faces-yes'));
    await answer('name', named('valya', 'Бабушка Валя', 38));
    expect(q('faces-no-similar')).not.toBeNull();
    expect(q('faces-empty')).toBeNull();
  });

  it('from a card: a No, a new list without that group, and its name leave nothing', async () => {
    const { rows, q, click, type, enter, answer, http, pass, settle } = await render({
      person: 'valya',
      page: facePage([VALYA], { waiting: 3 }),
    });
    await click(q('faces-no', rows()[0]));
    await answer('refuse', { ...named('valya', 'Бабушка Валя', 38), key: 'g:new', asOf: T2 });
    // Nobody is suggested to be her now: the new list counts none, and the row stays to be named.
    await pass(6000);
    http
      .expectOne((request) => request.url === LIST && request.params.get('limit') === '100')
      .flush(facePage([], { asOf: T2 }));
    await settle();
    expect(rows()).toHaveLength(1);
    await enter(await type(rows()[0]!, 'Лёша'));
    await answer('name', named('lyosha', 'Лёша', 38));
    expect(rows()).toHaveLength(0);
    expect(q('faces-no-similar')).not.toBeNull();
  });

  it('shows the photo of a face with the face framed, and comes back to the face', async () => {
    const { rows, all, click, focused, pass } = await render();
    await click(all('faces-photo', rows()[0])[2]!);
    const dialog = document.querySelector<HTMLElement>('mat-dialog-container')!;
    const image = dialog.querySelector<HTMLImageElement>('[data-test="face-photo-image"]')!;
    expect(image.getAttribute('src')).toBe('/api/v1/assets/photo-valya-3/preview?v=3');
    expect(dialog.querySelector('[data-test="face-photo-frame"]')).toBeNull();
    image.dispatchEvent(new Event('load'));
    await pass(1);
    const { left, top, width, height } = dialog.querySelector<HTMLElement>(
      '[data-test="face-photo-frame"]',
    )!.style;
    expect([left, top, width, height]).toEqual(['10%', '20%', '30%', '40%']);
    expect(dialog.querySelector('[data-test="face-photo-open"]')?.getAttribute('href')).toBe(
      '/photos/photo-valya-3',
    );
    dialog.querySelector<HTMLElement>('[data-test="face-photo-close"]')!.click();
    await pass(500);
    expect(document.querySelector('mat-dialog-container')).toBeNull();
    expect(focused().dataset['id']).toBe('valya-3');
  });

  it('the way from there to the photo itself leaves no dialog over it', async () => {
    const { rows, all, click, pass } = await render();
    await click(all('faces-photo', rows()[0])[0]!);
    document.querySelector<HTMLElement>('[data-test="face-photo-open"]')!.click();
    await pass(500);
    expect(document.querySelector('mat-dialog-container')).toBeNull();
  });

  describe('by itself', () => {
    const waiting = { ...ALL, waiting: 3 };
    /** What the server says after a naming: another suggestion, one group more. */
    const later = facePage([VALYA, group('olya', 9, 'Оля'), group('lyosha', 7, 'Лёша'), NOBODY], {
      ...{ asOf: T2, total: 5, rare: 1, waiting: 0 },
    });

    it('lets in what is new while photos are looked at, at the end of its section', async () => {
      const { asks, q, text, http, pass, settle, click, rows, answer } = await render({
        page: waiting,
      });
      await pass(4000);
      http.expectNone(AGAIN);
      await pass(2000);
      http.expectOne(AGAIN).flush(later);
      await settle();
      expect(asks()).toEqual([
        'Is this Бабушка Валя? 38 photos',
        'Is this Лёша? 7 photos',
        'Is this Оля? 9 photos',
        // The other nameless group is no more.
        'Who is this? 214 photos',
      ]);
      expect(text(q('faces-left'))).toBe('5 groups left');
      expect(text(q('faces-rare'))).toBe('Rare faces (1)');
      expect(q('faces-waiting')).toBeNull();
      await click(q('faces-yes', rows()[1]));
      expect(await answer('name', named('lyosha', 'Лёша', 7))).toMatchObject({ asOf: T2 });
    });

    it('brings what follows from an answer given before the page was opened, or by another', async () => {
      const { asks, http, pass, settle } = await render({ page: facePage([NOBODY]) });
      expect(asks()).toEqual(['Who is this? 214 photos']);
      await pass(6000);
      http.expectOne(AGAIN).flush(facePage([VALYA, NOBODY], { asOf: T2 }));
      await settle();
      expect(asks()).toEqual(['Is this Бабушка Валя? 38 photos', 'Who is this? 214 photos']);
    });

    it('asks less and less often, and stops some time after the last answer', async () => {
      const { rows, q, click, answer, http, pass } = await render();
      for (let second = 0; second < 600; second++) {
        await pass(1000);
        for (const request of http.match(AGAIN)) request.flush(ALL);
      }
      await pass(120_000);
      http.expectNone(AGAIN);
      await click(q('faces-yes', rows()[0]));
      await answer('name', named('valya', 'Бабушка Валя', 38));
      let asked = 0;
      for (let second = 0; second < 600; second++) {
        await pass(1000);
        for (const request of http.match(AGAIN)) {
          asked++;
          request.flush(facePage([LYOSHA, NOBODY, OTHER], { rare: 2 }));
        }
      }
      expect(asked).toBe(5);
    });

    it('goes on while photos are waiting, but not out of sight', async () => {
      const { http, pass } = await render({ page: waiting });
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      await pass(120_000);
      http.expectNone(AGAIN);
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      for (let i = 0; i < 8; i++) {
        await pass(61_000);
        http.expectOne(AGAIN).flush(waiting);
      }
    });

    it('waits while a name is typed, a photo is looked at, or the page is touched', async () => {
      const { rows, all, click, type, http, pass } = await render({ page: waiting });
      const field = await type(rows()[2]!, 'Тё');
      await pass(30_000);
      http.expectNone(AGAIN);
      field.value = '';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await click(all('faces-photo', rows()[0])[0]!);
      await pass(30_000);
      http.expectNone(AGAIN);
      document.querySelector<HTMLElement>('[data-test="face-photo-close"]')!.click();
      for (let i = 0; i < 20; i++) {
        document.dispatchEvent(new Event('pointermove'));
        await pass(1000);
      }
      http.expectNone(AGAIN);
      await pass(4000);
      http.expectOne(AGAIN);
    });

    it('leaves alone a row that is open or has faces taken out', async () => {
      const { rows, asks, all, q, click, http, pass, settle, answer } = await render({
        page: waiting,
      });
      await click(all('faces-face', rows()[1])[0]!);
      await click(q('faces-more', rows()[3]) ?? all('faces-face', rows()[3])[0]!);
      await pass(8000);
      http.expectOne(AGAIN).flush(later);
      await settle();
      expect(asks()).toEqual([
        'Is this Бабушка Валя? 38 photos',
        'Is this Лёша? 3 photos',
        'Is this Оля? 9 photos',
        'Who is this? 214 photos',
        'Who is this? 4 photos',
      ]);
      await click(q('faces-yes', rows()[1]));
      // As of the list its faces were read from.
      expect(await answer('name', named('lyosha', 'Лёша', 3))).toMatchObject({ asOf: T1 });
    });

    it('a name begun while it asked is not touched by what comes', async () => {
      const { rows, asks, type, enter, http, pass, settle, focused, answer } = await render({
        page: waiting,
      });
      await pass(6000);
      const asked = http.expectOne(AGAIN);
      const field = await type(rows()[3]!, 'Тё');
      asked.flush({ ...later, waiting: 3 });
      await settle();
      expect(asks()).toHaveLength(4);
      expect(focused()).toBe(field);
      expect(field.isConnected).toBe(true);
      await enter(field);
      expect(await answer('name', named('t', 'Тё', 5))).toEqual({
        ...{ group: 'g:n2', asOf: T1, name: 'Тё' },
      });
    });

    it('nor is a group that grew meanwhile', async () => {
      const { rows, asks, type, enter, http, pass, settle, answer } = await render({
        page: waiting,
      });
      await pass(6000);
      const asked = http.expectOne(AGAIN);
      const field = await type(rows()[3]!, 'Тё');
      asked.flush(facePage([VALYA, LYOSHA, NOBODY, group('n2', 9)], { asOf: T2, waiting: 3 }));
      await settle();
      expect(asks()[3]).toBe('Who is this? 5 photos');
      await enter(field);
      expect(await answer('name', named('t', 'Тё', 5))).toMatchObject({ asOf: T1 });
    });

    it('nothing moves under a pointer that moves, and what came is asked for again', async () => {
      const { asks, http, pass, settle } = await render({ page: waiting });
      await pass(6000);
      const asked = http.expectOne(AGAIN);
      document.dispatchEvent(new Event('pointermove'));
      asked.flush({ ...later, waiting: 3 });
      await settle();
      expect(asks()[1]).toBe('Is this Лёша? 4 photos');
      await pass(3500);
      http.expectOne(AGAIN).flush(later);
      await settle();
      expect(asks()[1]).toBe('Is this Лёша? 7 photos');
    });

    it('a row with the focus stays as it is until the focus leaves it', async () => {
      const { rows, asks, q, text, click, answer, http, pass, settle, focused } = await render();
      await click(q('faces-delete', rows()[2]));
      await answer('delete', { actionId: 'a1', count: 214, person: null });
      const field = q('pick-input', rows()[2])!;
      expect(focused()).toBe(field);
      // Its faces turned out to be somebody's.
      const moved = facePage([VALYA, LYOSHA, group('olya', 5, 'Оля')], { asOf: T2 });
      await pass(5500);
      http.expectOne(AGAIN).flush(moved);
      await settle();
      expect(focused()).toBe(field);
      expect(asks()).toEqual([
        'Is this Бабушка Валя? 38 photos',
        'Is this Лёша? 4 photos',
        'Is this Оля? 5 photos',
        'Who is this? 5 photos',
      ]);
      expect(text(q('faces-left'))).toBe('4 groups left');
      // However long that takes.
      for (let i = 0; i < 6; i++) {
        await pass(61_000);
        for (const request of http.match(AGAIN)) request.flush(moved);
        await settle();
      }
      expect(rows()).toHaveLength(4);
      q('faces-yes', rows()[0])!.focus();
      await pass(61_000);
      http.expectOne(AGAIN).flush(moved);
      await settle();
      expect(rows()).toHaveLength(3);
      expect(text(q('faces-left'))).toBe('3 groups left');
      await pass(120_000);
      http.expectNone(AGAIN);
    });

    it('an answer about such a row does not blame somebody else', async () => {
      const { rows, q, text, click, type, enter, fail, snack, http, pass, settle } = await render({
        page: waiting,
      });
      q('pick-input', rows()[3])!.focus();
      await pass(6000);
      http.expectOne(AGAIN).flush(facePage([VALYA, LYOSHA, NOBODY], { asOf: T2 }));
      await settle();
      await enter(await type(rows()[3]!, 'Оля'));
      await fail('name', gone);
      expect(snack()).toBe('These faces are not in this group any more.');
      expect(rows()).toHaveLength(3);
      expect(text(q('faces-left'))).toBe('3 groups left');
      await click(q('faces-yes', rows()[0]));
    });

    it('an answer given meanwhile wins over what was asked before it', async () => {
      const { rows, asks, q, click, http, pass, settle } = await render({ page: waiting });
      await pass(6000);
      const asked = http.expectOne(AGAIN);
      await click(q('faces-yes', rows()[0]));
      asked.flush(later);
      await settle();
      expect(asks()[0]).toBe('Is this Лёша? 4 photos');
      expect(asks()).toHaveLength(3);
    });

    it('a refused suggestion too small to be listed stays', async () => {
      const page = facePage([group('lyosha', 2, 'Лёша')]);
      const { asks, q, text, click, answer, http, pass, settle } = await render({ page });
      await click(q('faces-no'));
      await answer('refuse', { ...named('lyosha', 'Лёша', 2), key: 'g:new', asOf: T2 });
      await pass(8000);
      http.expectOne(AGAIN).flush(facePage([], { rare: 1 }));
      await settle();
      expect(asks()).toEqual(['Who is this? 2 photos']);
      expect(text(q('faces-left'))).toBe('1 group left');
      expect(q('faces-rare')).toBeNull();
    });
  });

  it('later pages come at the end, and keep the first one’s time', async () => {
    let near: () => void = () => undefined;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(seen: (entries: object[]) => void) {
          near = () => seen([{ isIntersecting: true }]);
        }
        observe = () => undefined;
        disconnect = () => undefined;
      },
    );
    try {
      const { rows, q, click, http, settle, answer } = await render({
        page: facePage([VALYA, NOBODY], { nextCursor: 'c', total: 3 }),
      });
      near();
      await settle();
      http.expectOne(`${LIST}?cursor=c`).flush(facePage([NOBODY, OTHER], { asOf: T2, total: 3 }));
      await settle();
      expect(rows()).toHaveLength(3);
      await click(q('faces-delete', rows()[2]));
      expect(await answer('delete', { actionId: 'a', count: 5, person: null })).toEqual({
        ...{ group: 'g:n2', asOf: T1 },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('has no literal text in its templates', () => {
    for (const path of [
      `${FEATURE}/new-faces.page.html`,
      `${UI}/face-row.html`,
      `${UI}/face-photo.dialog.html`,
    ]) {
      expect(literalText(path)).toBe('');
    }
  });
});
