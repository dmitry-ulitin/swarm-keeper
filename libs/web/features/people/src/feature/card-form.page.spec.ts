import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import {
  AppearanceService,
  AuthService,
  keepUnsaved,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { PersonCard } from '../data-access';
import { LeaveFormDialog } from '../ui';
import { CardFormPage } from './card-form.page';
import { FEATURE, MEMBER, UI, VIEWER, card, fileLoader, literalText, tick } from './testing';

const VALYA = card('p1', 'Бабушка Валя', {
  surname: 'Петрова',
  birthDate: '1948-03-12',
  note: 'Любит ромашки.',
  version: 'v7',
  contacts: [
    { kind: 'phone', value: '+7 916 123-45-67', type: 'mobile', label: null },
    { kind: 'messenger', value: '@valya', type: null, label: 'Telegram' },
  ],
});

async function render(
  url: string,
  o: { card?: PersonCard; permissions?: string[]; lang?: 'en' | 'ru'; leave?: boolean } = {},
) {
  const dialog = vi.fn(() => ({ afterClosed: () => of(o.leave ?? false) }));
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      provideRouter(
        [
          { path: 'people/new', component: CardFormPage, canDeactivate: [keepUnsaved] },
          { path: 'people/:id/edit', component: CardFormPage, canDeactivate: [keepUnsaved] },
          { path: '**', children: [] },
        ],
        withComponentInputBinding(),
      ),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('people'),
      {
        provide: AuthService,
        useValue: { user: () => ({ id: 'u1' }), permissions: () => o.permissions ?? MEMBER },
      },
      { provide: MatDialog, useValue: { open: dialog } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'ru');
  const http = TestBed.inject(HttpTestingController);
  const router = TestBed.inject(Router);
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  const settle = async () => {
    await tick();
    harness.detectChanges();
    await tick();
  };
  await settle();
  const load = async (shown: PersonCard) => {
    http.expectOne({ method: 'GET', url: '/api/v1/people/p1' }).flush(shown);
    await settle();
  };
  if (o.card) await load(o.card);
  const root = harness.fixture.nativeElement as HTMLElement;
  const all = <T extends HTMLElement = HTMLInputElement>(name: string) => [
    ...root.querySelectorAll<T>(`[data-test="${name}"]`),
  ];
  const q = <T extends HTMLElement = HTMLInputElement>(name: string) => all<T>(name)[0] ?? null;
  const type = async (field: HTMLInputElement, value: string) => {
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await settle();
  };
  const press = async (name: string, i = 0) => {
    all(name)[i]!.click();
    await settle();
  };
  /** Adds a contact row of a kind from the menu. */
  const add = async (kind: string) => {
    await press('contact-add');
    document.querySelector<HTMLElement>(`[data-test="contact-add-${kind}"]`)!.click();
    await settle();
  };
  const saves = () => q<HTMLButtonElement>('form-save')!;
  const patch = () => http.expectOne({ method: 'PATCH', url: '/api/v1/people/p1' });
  const refuse = async (code: string, params: object, status: number) => {
    patch().flush({ code, params }, { status, statusText: 'x' });
    await settle();
  };
  return {
    root,
    q,
    all,
    type,
    press,
    add,
    saves,
    patch,
    refuse,
    load,
    http,
    router,
    settle,
    dialog,
  };
}

describe('CardFormPage', () => {
  it('Save leads to the first contact that is wrong', async () => {
    const { all, type, press, http } = await render('/people/p1/edit', { card: VALYA });
    await type(all('contact-value')[0]!, '12');
    await press('form-save');
    http.expectNone({ method: 'PATCH' });
    expect(document.activeElement).toBe(all('contact-value')[0]);
  });

  it('a contact the server refuses is led to as well', async () => {
    const { all, type, press, refuse } = await render('/people/p1/edit', { card: VALYA });
    await type(all('contact-value')[1]!, '@valentina');
    await press('form-save');
    await refuse('INVALID_REQUEST', { field: 'contacts.1.value' }, 400);
    expect(document.activeElement).toBe(all('contact-value')[1]);
  });

  it('opens filled in, and sends only what changed', async () => {
    const { q, all, type, saves, press, patch, settle, router } = await render('/people/p1/edit', {
      card: VALYA,
    });
    expect(q('form-name')!.value).toBe('Бабушка Валя');
    expect(q('form-surname')!.value).toBe('Петрова');
    expect(q('form-birth')!.querySelector<HTMLInputElement>('[data-test="date-year"]')!.value).toBe(
      '1948',
    );
    expect(all('contact-value').map((i) => i.value)).toEqual(['+7 916 123-45-67', '@valya']);
    expect(all('contact-label').map((i) => i.value)).toEqual(['Мобильный', 'Telegram']);
    expect(saves().disabled).toBe(true);
    await type(q('form-first-name')!, ' Валентина ');
    await type(q('form-surname')!, '');
    expect(saves().disabled).toBe(false);
    await press('form-save');
    const req = patch();
    expect(req.request.body).toEqual({ firstName: 'Валентина', surname: null, version: 'v7' });
    req.flush({ ...VALYA, firstName: 'Валентина', surname: null });
    await settle();
    expect(router.url).toBe('/people/p1');
  });

  it('changed back is not a change', async () => {
    const { q, type, saves } = await render('/people/p1/edit', { card: VALYA });
    await type(q('form-name')!, 'Валя');
    expect(saves().disabled).toBe(false);
    await type(q('form-name')!, 'Бабушка Валя ');
    expect(saves().disabled).toBe(true);
  });

  it('contacts go whole, without the rows left empty', async () => {
    const { all, add, type, press, patch } = await render('/people/p1/edit', { card: VALYA });
    await add('email');
    await add('phone');
    expect(all('contact-row')).toHaveLength(4);
    await type(all('contact-value')[3]!, '112');
    await type(all('contact-label')[3]!, 'дом');
    await press('form-save');
    expect(patch().request.body).toEqual({
      version: 'v7',
      contacts: [...VALYA.contacts, { kind: 'phone', value: '112', type: 'home', label: null }],
    });
  });

  it('an empty row alone is not a change', async () => {
    const { add, saves } = await render('/people/p1/edit', { card: VALYA });
    await add('email');
    expect(saves().disabled).toBe(true);
  });

  it('a wrong contact is pointed out at its row and not sent', async () => {
    const { root, all, type, press, http } = await render('/people/p1/edit', { card: VALYA });
    await type(all('contact-value')[0]!, '12');
    expect(root.querySelector('[data-test="contact-error"]')).toBeNull();
    await press('form-save');
    http.expectNone({ method: 'PATCH' });
    expect(all('contact-row')[0]!.textContent).toContain('хотя бы три цифры');
    expect(all('contact-row')[1]!.querySelector('[data-test="contact-error"]')).toBeNull();
  });

  it("the server's refusal of a contact lands on the row it was", async () => {
    const r = await render('/people/p1/edit', { card: VALYA });
    await r.add('email');
    await r.add('email');
    await r.type(r.all('contact-value')[3]!, 'valya@example.com');
    await r.press('form-save');
    await r.refuse('INVALID_REQUEST', { field: 'contacts.2.value' }, 400);
    const wrong = () =>
      r.all('contact-row').map((row) => !!row.querySelector('[data-test="contact-error"]'));
    expect(wrong()).toEqual([false, false, false, true]);
    await r.type(r.all('contact-value')[3]!, 'v@example.com');
    expect(wrong()).toEqual([false, false, false, false]);
  });

  it('rows move, the focus with them', async () => {
    const { all, press, patch } = await render('/people/p1/edit', { card: VALYA });
    expect((all('contact-up')[0] as unknown as HTMLButtonElement).disabled).toBe(true);
    all('contact-up')[1]!.focus();
    await press('contact-up', 1);
    expect(all('contact-value').map((i) => i.value)).toEqual(['@valya', '+7 916 123-45-67']);
    // It cannot go higher, so its other button takes the focus.
    expect(document.activeElement).toBe(all('contact-down')[0]);
    await press('contact-down', 0);
    await press('contact-up', 1);
    await press('form-save');
    expect(patch().request.body.contacts.map((c: { value: string }) => c.value)).toEqual([
      '@valya',
      '+7 916 123-45-67',
    ]);
  });

  it('a removed row is gone', async () => {
    const { press, patch } = await render('/people/p1/edit', { card: VALYA });
    await press('contact-remove', 0);
    await press('form-save');
    expect(patch().request.body.contacts).toEqual([VALYA.contacts[1]]);
  });

  it('there is no adding past thirty', async () => {
    const contacts = Array.from({ length: 29 }, (_, i) => ({
      ...VALYA.contacts[0]!,
      value: `112 ${i}`,
    }));
    const { add, q, all } = await render('/people/p1/edit', { card: { ...VALYA, contacts } });
    await add('phone');
    expect(all('contact-row')).toHaveLength(30);
    expect(q('contact-add')).toBeNull();
  });

  it('a taken name says so and leads to who has it', async () => {
    const { q, type, press, refuse } = await render('/people/p1/edit', { card: VALYA });
    await type(q('form-name')!, 'Мария');
    await press('form-save');
    await refuse('PERSON_NAME_TAKEN', { id: 'p2' }, 409);
    expect(q('form-name-taken')?.querySelector('a')?.getAttribute('href')).toBe('/people/p2');
    await type(q('form-name')!, 'Мария И.');
    expect(q('form-name-taken')).toBeNull();
  });

  it('a card is not left without a name', async () => {
    const { q, type, press, http, root } = await render('/people/p1/edit', { card: VALYA });
    await type(q('form-name')!, '  ');
    await press('form-save');
    http.expectNone({ method: 'PATCH' });
    expect(root.querySelector('[data-test="form-name-error"]')).not.toBeNull();
  });

  it('a wrong date blocks Save', async () => {
    const { q, type, press, http, root } = await render('/people/p1/edit', { card: VALYA });
    await type(q('form-birth')!.querySelector('[data-test="date-day"]')!, '41');
    await press('form-save');
    http.expectNone({ method: 'PATCH' });
    expect(root.querySelector('[data-test="date-error"]')).not.toBeNull();
  });

  it('a death before the birth blocks Save', async () => {
    const { q, type, press, http } = await render('/people/p1/edit', { card: VALYA });
    await type(q('form-death')!.querySelector('[data-test="date-year"]')!, '1947');
    await press('form-save');
    http.expectNone({ method: 'PATCH' });
    expect(q('form-death')!.textContent).toContain('раньше');
    await type(q('form-death')!.querySelector('[data-test="date-year"]')!, '1948');
    await press('form-save');
    http.expectOne({ method: 'PATCH', url: '/api/v1/people/p1' });
  });

  it('a card someone else has changed keeps what was typed until the new one is asked for', async () => {
    const r = await render('/people/p1/edit', { card: VALYA });
    await r.type(r.q('form-first-name')!, 'Валентина');
    await r.press('form-save');
    await r.refuse('PERSON_CHANGED', { id: 'p1' }, 409);
    expect(r.q('form-changed')).not.toBeNull();
    expect(r.q('form-first-name')!.value).toBe('Валентина');
    expect(r.saves().disabled).toBe(true);
    await r.press('form-reload');
    await r.load({ ...VALYA, firstName: 'Валя', version: 'v8' });
    expect(r.q('form-changed')).toBeNull();
    expect(r.q('form-first-name')!.value).toBe('Валя');
    await r.type(r.q('form-first-name')!, 'Валентина');
    await r.press('form-save');
    expect(r.patch().request.body).toEqual({ firstName: 'Валентина', version: 'v8' });
  });

  it('another failure is said, and Save can be pressed again', async () => {
    const r = await render('/people/p1/edit', { card: VALYA });
    await r.type(r.q('form-first-name')!, 'Валентина');
    await r.press('form-save');
    await r.refuse('BOOM', {}, 500);
    expect(r.q('form-error')?.textContent).toContain('Что-то пошло не так');
    expect(r.saves().disabled).toBe(false);
  });

  it('leaving asks while there are changes, and only then', async () => {
    const kept = await render('/people/p1/edit', { card: VALYA });
    await kept.type(kept.q('form-name')!, 'Валя');
    await kept.router.navigateByUrl('/people');
    expect(kept.dialog).toHaveBeenCalledWith(LeaveFormDialog);
    expect(kept.router.url).toBe('/people/p1/edit');
    const closing = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(closing);
    expect(closing.defaultPrevented).toBe(true);
    TestBed.resetTestingModule();

    const left = await render('/people/p1/edit', { card: VALYA, leave: true });
    await left.type(left.q('form-name')!, 'Валя');
    await left.router.navigateByUrl('/people');
    expect(left.router.url).toBe('/people');
    TestBed.resetTestingModule();

    const same = await render('/people/p1/edit', { card: VALYA });
    const quiet = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(quiet);
    expect(quiet.defaultPrevented).toBe(false);
    await same.router.navigateByUrl('/people');
    expect(same.dialog).not.toHaveBeenCalled();
    expect(same.router.url).toBe('/people');
  });

  it('a date that cannot be read is a change too', async () => {
    const r = await render('/people/p1/edit', { card: VALYA });
    await r.type(r.q('form-birth')!.querySelector('[data-test="date-day"]')!, '41');
    await r.router.navigateByUrl('/people');
    expect(r.dialog).toHaveBeenCalled();
  });

  it('a new card starts at its name, is made, and takes the place of the form', async () => {
    const r = await render('/people/new');
    expect(document.activeElement).toBe(r.q('form-name'));
    expect(r.saves().disabled).toBe(true);
    await r.type(r.q('form-name')!, ' Сергей Юрьевич ');
    await r.add('phone');
    await r.type(r.all('contact-value')[0]!, '112');
    const navigate = vi.spyOn(r.router, 'navigate');
    await r.press('form-save');
    const req = r.http.expectOne({ method: 'POST', url: '/api/v1/people' });
    expect(req.request.body).toEqual({
      name: 'Сергей Юрьевич',
      contacts: [{ kind: 'phone', value: '112', type: null, label: null }],
    });
    req.flush(card('p9', 'Сергей Юрьевич'));
    await r.settle();
    expect(navigate).toHaveBeenCalledWith(['/people', 'p9'], { replaceUrl: true });
    expect(r.router.url).toBe('/people/p9');
    expect(r.dialog).not.toHaveBeenCalled();
  });

  it('a viewer edits their own card, and is led away from the others', async () => {
    const added = await render('/people/new', { permissions: VIEWER });
    expect(added.router.url).toBe('/people');
    TestBed.resetTestingModule();
    const other = await render('/people/p1/edit', { permissions: VIEWER, card: VALYA });
    expect(other.router.url).toBe('/people');
    TestBed.resetTestingModule();
    const account = { userId: 'u1', name: 'Я', role: 'viewer' };
    const own = await render('/people/p1/edit', {
      permissions: VIEWER,
      card: { ...VALYA, userId: 'u1', account },
    });
    expect(own.router.url).toBe('/people/p1/edit');
    expect(own.q('form-name')).not.toBeNull();
  });

  it('a card that is gone says so', async () => {
    const r = await render('/people/p1/edit');
    r.http
      .expectOne('/api/v1/people/p1')
      .flush({ code: 'PERSON_NOT_FOUND', params: {} }, { status: 404, statusText: 'x' });
    await r.settle();
    expect(r.q('card-gone')).not.toBeNull();
    expect(r.q('form-save')).toBeNull();
  });

  it('has no literal text in its templates', () => {
    expect(literalText(`${FEATURE}/card-form.page.html`)).toBe('');
    expect(literalText(`${UI}/contact-rows.html`)).toBe('');
    expect(literalText(`${UI}/leave-form.dialog.html`)).toBe('');
  });
});
