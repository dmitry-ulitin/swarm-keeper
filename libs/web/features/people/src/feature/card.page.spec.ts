import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { PersonCard } from '../data-access';
import { ConfirmPersonDeleteDialog } from '../ui';
import { AccountDialog } from './account.dialog';
import { CardPage } from './card.page';
import { ADMIN, FEATURE, MEMBER, UI, VIEWER, card, fileLoader, literalText, tick } from './testing';

const FULL = card('p1', 'Бабушка Валя', {
  surname: 'Петрова',
  firstName: 'Валентина',
  middleName: 'Сергеевна',
  birthSurname: 'Смирнова',
  birthDate: '1948-03-12',
  deathDate: '2020',
  note: 'Любит ромашки.\nЗвонить после 11.',
  documentCount: 12,
  contacts: [
    { kind: 'phone', value: '+7 (916) 123-45-67', type: 'mobile', label: null },
    { kind: 'messenger', value: '@valya', type: null, label: 'Telegram' },
    { kind: 'email', value: 'valya@example.com', type: null, label: null },
    { kind: 'address', value: 'Москва\nдомофон 12', type: 'home', label: null },
    { kind: 'link', value: 'https://example.com', type: null, label: null },
  ],
});
const EMPTY = card('p2', 'Сергей Юрьевич, врач');
const ANNA = { userId: 'u2', name: 'Анна', role: 'member' };

async function render(
  shown: PersonCard | { status: number },
  o: {
    permissions?: string[];
    lang?: 'en' | 'ru';
    twoFactorRequired?: boolean;
    closed?: unknown;
  } = {},
) {
  const dialog = vi.fn(() => ({ afterClosed: () => of(o.closed) }));
  const snack = vi.fn();
  const refresh = vi.fn(async () => undefined);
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
        useValue: {
          user: () => ({ id: 'u1' }),
          permissions: () => o.permissions ?? MEMBER,
          twoFactorRequired: () => o.twoFactorRequired ?? false,
          refresh,
        },
      },
      { provide: MatDialog, useValue: { open: dialog } },
      { provide: MatSnackBar, useValue: { open: snack } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'ru');
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(CardPage);
  fixture.componentRef.setInput('id', 'p1');
  TestBed.tick();
  const settle = async () => {
    await tick();
    fixture.detectChanges();
    await tick();
  };
  const answer = async (a: typeof shown) => {
    const req = http.expectOne({ method: 'GET', url: '/api/v1/people/p1' });
    if ('status' in a) {
      req.flush({ code: 'PERSON_NOT_FOUND', params: {} }, { status: a.status, statusText: 'x' });
    } else req.flush(a);
    await settle();
  };
  await answer(shown);
  const el = fixture.nativeElement as HTMLElement;
  const q = (name: string) => el.querySelector<HTMLElement>(`[data-test="${name}"]`);
  const facts = () =>
    [...el.querySelectorAll('dt')].map((dt) => [
      dt.textContent?.trim(),
      dt.nextElementSibling?.querySelector('[data-test="value"]')?.textContent?.trim(),
    ]);
  const router = TestBed.inject(Router);
  return { el, q, facts, http, answer, settle, dialog, snack, refresh, router };
}

/** Opens the ⋮ menu and presses Delete in it. */
async function pressDelete(r: Awaited<ReturnType<typeof render>>) {
  r.q('card-menu')!.click();
  await r.settle();
  document.querySelector<HTMLElement>('[data-test="card-delete"]')!.click();
  await r.settle();
}

describe('CardPage', () => {
  it('shows what is filled in, contacts in their order', async () => {
    const { q, facts, el } = await render(FULL);
    expect(q('card-name')?.textContent?.trim()).toBe('Бабушка Валя');
    expect(el.textContent).toContain('Петрова Валентина Сергеевна');
    expect(el.textContent).toContain('Фамилия при рождении: Смирнова');
    expect(facts().map(([label, value]) => [label, value?.replace(/\u00a0/g, ' ')])).toEqual([
      ['Дата рождения', '12 марта 1948 г.'],
      ['Дата смерти', '2020'],
      ['Мобильный', '+7 (916) 123-45-67'],
      ['Telegram', '@valya'],
      ['Почта', 'valya@example.com'],
      ['Дом', 'Москва\nдомофон 12'],
      ['Ссылка', 'https://example.com'],
      ['Заметка', 'Любит ромашки.\nЗвонить после 11.'],
      ['Документы', '12'],
    ]);
    expect(q('card-empty')).toBeNull();
  });

  it('leaves out what is not', async () => {
    const { facts, el } = await render(EMPTY);
    expect(facts()).toEqual([]);
    expect(el.textContent).not.toContain('Фамилия при рождении');
  });

  it('a phone, an email and a link open what they are; the rest is text', async () => {
    const { el } = await render(FULL);
    const links = [...el.querySelectorAll<HTMLAnchorElement>('a[data-test="card-contact"]')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      'tel:+79161234567',
      'mailto:valya@example.com',
      'https://example.com',
    ]);
    expect(links[2]!.target).toBe('_blank');
    expect(links[2]!.rel).toBe('noopener noreferrer');
    expect(links[0]!.target).toBe('');
    expect(el.querySelectorAll('[data-test="card-contact"]')).toHaveLength(5);
  });

  it('Documents leads to those that name them', async () => {
    const { q } = await render(FULL);
    expect(q('card-documents')?.getAttribute('href')).toBe('/documents?person=p1');
  });

  it('members edit any card, a viewer their own only', async () => {
    const own = { ...FULL, userId: 'u1', account: { userId: 'u1', name: 'Я', role: 'viewer' } };
    for (const [shown, permissions, may] of [
      [FULL, MEMBER, true],
      [FULL, VIEWER, false],
      [own, VIEWER, true],
    ] as const) {
      const { q } = await render(shown, { permissions });
      expect(q('card-edit')?.getAttribute('href') ?? null).toBe(may ? '/people/p1/edit' : null);
      TestBed.resetTestingModule();
    }
  });

  it('an almost empty card asks those who may edit to fill it in', async () => {
    const { q } = await render(EMPTY);
    expect(q('card-empty')).not.toBeNull();
    TestBed.resetTestingModule();
    const viewer = await render(EMPTY, { permissions: VIEWER });
    expect(viewer.q('card-empty')).toBeNull();
  });

  it('an admin deletes a card after confirming', async () => {
    const r = await render(FULL, { permissions: ADMIN, closed: true });
    await pressDelete(r);
    expect(r.dialog).toHaveBeenCalledWith(ConfirmPersonDeleteDialog, {
      data: { name: 'Бабушка Валя', count: 12 },
    });
    r.http.expectOne({ method: 'DELETE', url: '/api/v1/people/p1' }).flush(null);
    await r.settle();
    expect(r.router.url).toBe('/people');
  });

  it('a card that could not be deleted stays and says why', async () => {
    const r = await render(FULL, { permissions: ADMIN, closed: true });
    await pressDelete(r);
    r.http
      .expectOne({ method: 'DELETE', url: '/api/v1/people/p1' })
      .flush({ code: 'PERSON_IS_MEMBER', params: {} }, { status: 409, statusText: 'x' });
    await r.settle();
    expect(r.snack.mock.calls[0]?.[0]).toContain('аккаунт');
    await r.answer({ ...FULL, userId: 'u2', account: ANNA });
    expect(r.q('card-account')?.textContent).toContain('Анна');
  });

  it("a member's card is not deleted, and who may not delete is not offered to", async () => {
    const member = await render({ ...FULL, account: ANNA }, { permissions: ADMIN });
    expect(member.q('card-menu')).toBeNull();
    TestBed.resetTestingModule();
    const plain = await render(FULL);
    expect(plain.q('card-menu')).toBeNull();
  });

  it('shows the account with its role; owners and admins change it', async () => {
    const changed = { ...EMPTY, id: 'p1', account: { userId: 'u3', name: 'Пётр', role: 'viewer' } };
    const r = await render({ ...EMPTY, account: ANNA }, { permissions: ADMIN, closed: changed });
    expect(r.q('card-account')?.textContent?.replace(/\s+/g, ' ')).toContain('Анна · Участник');
    expect(r.q('card-invite')).toBeNull();
    r.q('card-account-change')!.click();
    await r.settle();
    expect(r.dialog).toHaveBeenCalledWith(AccountDialog, {
      data: { card: { ...EMPTY, account: ANNA } },
    });
    expect(r.q('card-account')?.textContent).toContain('Пётр');
    // The caller's own card may be another one now.
    expect(r.refresh).toHaveBeenCalled();
    TestBed.resetTestingModule();
    const plain = await render({ ...EMPTY, account: ANNA });
    expect(plain.q('card-account')?.textContent).toContain('Анна');
    expect(plain.q('card-account-change')).toBeNull();
  });

  it('a card without an account leads to an invitation', async () => {
    const r = await render(EMPTY, { permissions: ADMIN });
    expect(r.q('card-invite')?.getAttribute('href')).toBe('/settings/family?invite=p2');
    expect(r.q('card-account-change')).not.toBeNull();
    TestBed.resetTestingModule();
    const plain = await render(EMPTY);
    expect(plain.q('card-account')).toBeNull();
  });

  it('someone who has died is not invited', async () => {
    const r = await render(FULL, { permissions: ADMIN });
    expect(r.q('card-account')).toBeNull();
  });

  it('without the required 2FA nothing the server would refuse is offered', async () => {
    const o = { permissions: ADMIN, twoFactorRequired: true };
    const free = await render(EMPTY, o);
    expect(free.q('card-menu')).toBeNull();
    expect(free.q('card-invite')).toBeNull();
    expect(free.q('card-account-change')).toBeNull();
    expect(free.q('card-edit')).not.toBeNull();
    TestBed.resetTestingModule();
    const taken = await render({ ...EMPTY, account: ANNA }, o);
    expect(taken.q('card-account-change')).toBeNull();
  });

  it('a card that is gone leads back to People', async () => {
    const { q } = await render({ status: 404 });
    expect(q('card-gone')?.querySelector('a')?.getAttribute('href')).toBe('/people');
    expect(q('card-error')).toBeNull();
  });

  it('a card that did not load can be asked for again', async () => {
    const r = await render({ status: 500 });
    expect(r.q('card-gone')).toBeNull();
    r.q('card-retry')!.click();
    await r.settle();
    await r.answer(FULL);
    expect(r.q('card-name')).not.toBeNull();
  });

  it('has no literal text in its templates', () => {
    expect(literalText(`${FEATURE}/card.page.html`)).toBe('');
    expect(literalText(`${UI}/confirm-person-delete.dialog.html`)).toBe('');
  });
});
