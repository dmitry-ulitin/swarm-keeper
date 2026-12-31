import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, UploadHub, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PeoplePage } from './people.page';
import { FEATURE, MEMBER, VIEWER, fileLoader, literalText, person, tick } from './testing';

const PEOPLE = [
  person('p1', 'Бабушка Валя', {
    surname: 'Петрова',
    firstName: 'Валентина',
    middleName: 'Сергеевна',
    birthDate: '1948-03-12',
  }),
  person('p2', 'Иван Петров', { surname: 'Петров', firstName: 'Иван' }),
  person('p3', 'Прадед', { birthDate: '1921', deathDate: '1944' }),
];

const list = (q?: string) => ({
  method: 'GET',
  url: q === undefined ? '/api/v1/people' : `/api/v1/people?q=${encodeURIComponent(q)}`,
});

const FACES = { method: 'GET', url: '/api/v1/faces/groups?limit=1' };
const faces = (total: number, rare: number, waiting = 0) => ({
  asOf: '2026-12-27T10:00:00.000Z',
  groups: [],
  nextCursor: null,
  total,
  rare,
  waiting,
});

async function render(
  o: { url?: string; q?: string; permissions?: string[]; lang?: 'en' | 'ru' } = {},
) {
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      provideRouter(
        [
          { path: 'people', component: PeoplePage },
          { path: '**', children: [] },
        ],
        withComponentInputBinding(),
      ),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('people'),
      {
        provide: AuthService,
        useValue: {
          activeFamily: () => ({ id: 'f1', name: 'Ивановы', role: 'member' }),
          permissions: () => o.permissions ?? MEMBER,
          personal: () => false,
        },
      },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'ru');
  const http = TestBed.inject(HttpTestingController);
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(o.url ?? '/people');
  await tick();
  const el = harness.routeNativeElement!;
  const settle = async () => {
    await tick();
    harness.detectChanges();
    await tick();
  };
  const answer = async (people = PEOPLE, q = o.q) => {
    http.expectOne(list(q)).flush({ people });
    await settle();
  };
  const hook = (name: string) => el.querySelector<HTMLElement>(`[data-test="${name}"]`);
  const rows = () => [...el.querySelectorAll<HTMLAnchorElement>('[data-test="person-row"]')];
  const type = (value: string) => {
    const input = hook('people-search') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    harness.detectChanges();
    await vi.advanceTimersByTimeAsync(1);
  };
  return { el, http, answer, settle, hook, rows, type, wait, router: TestBed.inject(Router) };
}

/** The texts of an element one after another, as they are read. */
const words = (el: HTMLElement) =>
  [...el.querySelectorAll('*')]
    .filter((e) => e.children.length === 0)
    .map((e) => e.textContent?.trim())
    .filter(Boolean)
    .join(' ');

describe('PeoplePage', () => {
  afterEach(() => vi.useRealTimers());

  it('lists people with their full name and years, each leading to a card', async () => {
    const { answer, rows } = await render();
    await answer();
    expect(rows().map(words)).toEqual([
      'БВ Бабушка Валя Петрова Валентина Сергеевна · 1948',
      'ИП Иван Петров Петров Иван',
      'П Прадед 1921 – 1944',
    ]);
    expect(rows()[0]!.getAttribute('href')).toBe('/people/p1');
  });

  it('does not repeat a full name that is the shown name', async () => {
    const { answer, rows } = await render({ lang: 'en' });
    await answer();
    expect(words(rows()[1]!)).toBe('ИП Иван Петров');
  });

  it('asks once typing settles, and keeps the search in the address', async () => {
    const { answer, http, type, wait, rows, router } = await render();
    await answer();
    vi.useFakeTimers();
    type('ва');
    // `wait` adds one more millisecond.
    await wait(298);
    http.expectNone(list('ва'));
    type('валя ');
    await wait(300);
    http.expectNone(list('ва'));
    const asked = http.expectOne(list('валя'));
    expect(rows()).toHaveLength(3);
    asked.flush({ people: [PEOPLE[0]!] });
    await wait(1);
    expect(rows()).toHaveLength(1);
    expect(router.url).toBe(`/people?q=${encodeURIComponent('валя')}`);
  });

  it('an older answer never replaces a newer one', async () => {
    const { answer, http, type, wait, rows } = await render();
    await answer();
    vi.useFakeTimers();
    type('ва');
    await wait(300);
    const older = http.expectOne(list('ва'));
    type('валя');
    await wait(300);
    http.expectOne(list('валя')).flush({ people: [PEOPLE[0]!] });
    await wait(1);
    expect(older.cancelled).toBe(true);
    expect(rows()).toHaveLength(1);
  });

  it('opens with the search in the address, as Back from a card does', async () => {
    const { answer, hook } = await render({ url: '/people?q=ivan', q: 'ivan' });
    await answer([PEOPLE[1]!]);
    expect((hook('people-search') as HTMLInputElement).value).toBe('ivan');
  });

  it('nobody yet and nobody found are different', async () => {
    const empty = await render();
    await empty.answer([]);
    expect(empty.hook('people-empty')).not.toBeNull();
    expect(empty.hook('people-nothing')).toBeNull();
    TestBed.resetTestingModule();
    const nothing = await render({ url: '/people?q=x', q: 'x' });
    await nothing.answer([]);
    expect(nothing.hook('people-empty')).toBeNull();
    expect(nothing.hook('people-nothing')?.textContent).toContain('Никого не нашлось');
  });

  it('a list that did not load can be asked for again', async () => {
    const { http, settle, hook, rows } = await render();
    http.expectOne(list()).error(new ProgressEvent('offline'));
    await settle();
    expect(hook('people-empty')).toBeNull();
    hook('people-retry')!.click();
    await settle();
    http.expectOne(list()).flush({ people: PEOPLE });
    await settle();
    expect(rows()).toHaveLength(3);
  });

  it('those who upload add people; a viewer does not', async () => {
    const member = await render();
    await member.answer();
    expect(member.hook('person-add-card')?.getAttribute('href')).toBe('/people/new');
    TestBed.resetTestingModule();
    const viewer = await render({ permissions: VIEWER });
    await viewer.answer([]);
    expect(viewer.hook('person-add-card')).toBeNull();
  });

  it('shows faces in the rows, and initials to those without one', async () => {
    const { answer, rows } = await render();
    await answer([
      person('p1', 'Бабушка Валя', { faceId: 'f1', faceVersion: 2 }),
      person('p2', 'Иван'),
    ]);
    expect(rows().map((row) => row.querySelector('img')?.getAttribute('src'))).toEqual([
      '/api/v1/faces/f1/picture?v=2',
      undefined,
    ]);
  });

  it('leads to the new faces while there are some; rare ones have no number', async () => {
    for (const [total, rare, text] of [
      [8, 0, 'Новые лица: 8 групп'],
      [1, 2, 'Новые лица: 1 группа'],
      [0, 1, 'Новые лица: остались только редкие'],
    ] as const) {
      const { answer, http, settle, hook } = await render();
      expect(hook('people-faces')).toBeNull();
      http.expectOne(FACES).flush(faces(total, rare));
      await answer();
      await settle();
      expect(hook('people-faces')?.textContent?.trim()).toBe(text);
      expect(hook('people-faces')?.getAttribute('href')).toBe('/people/faces');
      TestBed.resetTestingModule();
    }
  });

  it('says nothing of new faces when there are none, or when they did not load', async () => {
    const none = await render();
    none.http.expectOne(FACES).flush(faces(0, 0));
    await none.answer();
    expect(none.hook('people-faces')).toBeNull();
    TestBed.resetTestingModule();
    const failed = await render();
    failed.http.expectOne(FACES).flush(null, { status: 500, statusText: 'x' });
    await failed.answer();
    expect(failed.hook('people-faces')).toBeNull();
    expect(failed.rows()).toHaveLength(3);
  });

  it('brings the new faces by itself while photos are being looked at', async () => {
    const { http, hook, wait } = await render();
    vi.useFakeTimers();
    http.expectOne(FACES).flush(faces(0, 0, 2));
    await wait(1);
    expect(hook('people-faces')).toBeNull();
    await wait(5_000);
    http.expectOne(FACES).flush(null, { status: 500, statusText: 'x' });
    await wait(10_000);
    // Somebody moves the pointer when the answer comes: the list must not move under it.
    const early = http.expectOne(FACES);
    document.dispatchEvent(new Event('pointermove'));
    early.flush(faces(1, 0, 0));
    await wait(1);
    expect(hook('people-faces')).toBeNull();
    await wait(1_500);
    http.expectOne(FACES).flush(faces(1, 0, 0));
    await wait(1);
    expect(hook('people-faces')?.textContent?.trim()).toBe('Новые лица: 1 группа');
  });

  it('asks for the new faces again when the first reading failed, then goes on while photos wait', async () => {
    const { http, hook, wait } = await render();
    vi.useFakeTimers();
    http.expectOne(FACES).flush(null, { status: 500, statusText: 'x' });
    await wait(1);
    await wait(5_000);
    http.expectOne(FACES).flush(faces(0, 0, 2));
    await wait(1);
    expect(hook('people-faces')).toBeNull();
    await wait(10_000);
    http.expectOne(FACES).flush(faces(1, 0));
    await wait(1);
    expect(hook('people-faces')?.textContent?.trim()).toBe('Новые лица: 1 группа');
  });

  it('does not ask again when no photo waits', async () => {
    const { http, wait } = await render();
    vi.useFakeTimers();
    http.expectOne(FACES).flush(faces(1, 0));
    await wait(120_000);
    http.expectNone(FACES);
  });

  it("leaves the header's Upload to photos", async () => {
    const { answer } = await render();
    await answer();
    expect(TestBed.inject(UploadHub).pageKind()).not.toBe('document');
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/people.page.html`)).toBe('');
  });
});
