import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import type { FamilyMember, PersonCard } from '../data-access';
import { AccountDialog } from './account.dialog';
import { FEATURE, card, fileLoader, literalText, tick } from './testing';

const member = (userId: string, name: string, personId: string | null): FamilyMember => ({
  id: `m-${userId}`,
  userId,
  name,
  email: `${userId}@example.test`,
  role: 'member',
  createdAt: '2026-11-23T10:00:00.000Z',
  personId,
});
/** As `GET /family/members` answers: a bare list. */
const MEMBERS: FamilyMember[] = [
  member('u1', 'Дмитрий', 'p1'),
  member('u2', 'Анна', 'p2'),
  member('u3', 'Пётр', null),
];

async function render(shown: PersonCard) {
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      fileLoader,
      provideTranslocoScope('people'),
      { provide: MAT_DIALOG_DATA, useValue: { card: shown } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(AccountDialog);
  TestBed.tick();
  const settle = async () => {
    await tick();
    fixture.detectChanges();
    await tick();
  };
  http.expectOne('/api/v1/family/members').flush(MEMBERS);
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const q = (name: string) => el.querySelector<HTMLElement>(`[data-test="${name}"]`);
  const options = () => [
    ...el.querySelectorAll<HTMLInputElement>('[data-test="account-option"] input'),
  ];
  const pick = async (i: number) => {
    options()[i]!.click();
    await settle();
  };
  return { el, q, options, pick, http, settle, close };
}

const taken = card('p1', 'Дима', {
  userId: 'u1',
  account: { userId: 'u1', name: 'Дмитрий', role: 'member' },
});

describe('AccountDialog', () => {
  it('offers the other members, and saves nothing until one is chosen', async () => {
    const { el, options, q, pick, http, settle, close } = await render(taken);
    expect(options().map((o) => o.value)).toEqual(['u2', 'u3']);
    expect(el.textContent).toContain('Анна');
    const save = q('account-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await pick(0);
    save.click();
    const req = http.expectOne({ method: 'PUT', url: '/api/v1/people/p1/account' });
    expect(req.request.body).toEqual({ userId: 'u2' });
    const changed = { ...taken, account: { userId: 'u2', name: 'Анна', role: 'member' } };
    req.flush(changed);
    await settle();
    expect(close).toHaveBeenCalledWith(changed);
  });

  it('warns that two members exchange cards', async () => {
    const { q, pick } = await render(taken);
    expect(q('account-warning')).toBeNull();
    await pick(0);
    expect(q('account-warning')?.textContent).toContain('Дмитрий и Анна обменяются карточками');
    // Someone without a card has none to give in exchange.
    await pick(1);
    expect(q('account-warning')).toBeNull();
  });

  it("warns that the member's former card stays without an account", async () => {
    const { q, pick } = await render(card('p9', 'Бабушка Валя'));
    await pick(1);
    expect(q('account-warning')?.textContent).toContain('останется без аккаунта');
    await pick(2);
    expect(q('account-warning')).toBeNull();
  });

  it('a refusal stays in the dialog', async () => {
    const { q, pick, http, settle, close } = await render(taken);
    await pick(0);
    q('account-save')!.click();
    http
      .expectOne({ method: 'PUT', url: '/api/v1/people/p1/account' })
      .flush({ code: 'NOT_FOUND', params: {} }, { status: 404, statusText: 'x' });
    await settle();
    expect(close).not.toHaveBeenCalled();
    expect(q('account-error')?.textContent).toContain('больше нет в семье');
    expect((q('account-save') as HTMLButtonElement).disabled).toBe(false);
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/account.dialog.html`)).toBe('');
  });
});
