import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import {
  AppearanceService,
  AuthError,
  AuthService,
  PeopleApi,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import { FamilyApi } from '../data-access';
import { InviteDialog } from './invite.dialog';
import {
  ALONE,
  FEATURE,
  ME,
  PEOPLE,
  errorText,
  familyText,
  fakeApi,
  fakeAuth,
  fakePeople,
  fileLoader,
  literalText,
} from './testing';

async function render(
  auth = fakeAuth(),
  api = fakeApi(),
  people = fakePeople(),
  personId: string | null = null,
) {
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('family'),
      { provide: AuthService, useValue: auth },
      { provide: FamilyApi, useValue: api },
      { provide: PeopleApi, useValue: people },
      { provide: MAT_DIALOG_DATA, useValue: { personId } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const fixture = TestBed.createComponent(InviteDialog);
  // Not whenStable(): it would wait for a list that has not come yet.
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const dialog = fixture.componentInstance as unknown as {
    roles: () => string[];
    model: () => { email: string; role: string; locale: string; personId: string };
  };
  const send = async () => {
    const input = el.querySelector('[data-test="email"]') as HTMLInputElement;
    input.value = 'bob@example.test';
    input.dispatchEvent(new Event('input'));
    await settle();
    (el.querySelector('[data-test="send"]') as HTMLElement).click();
    await settle();
  };
  const select = () => el.querySelector<HTMLSelectElement>('[data-test="invite-person"]')!;
  const pick = async (id: string) => {
    select().value = id;
    select().dispatchEvent(new Event('input'));
    select().dispatchEvent(new Event('change'));
    await settle();
  };
  return { auth, api, people, close, fixture, el, dialog, send, select, pick, settle };
}

/** An answer that comes when told to. */
function later<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('InviteDialog', () => {
  it('offers no Owner role to an admin', async () => {
    const { dialog } = await render(fakeAuth({ ...ME, role: 'admin' }));
    expect(dialog.roles()).toEqual(['admin', 'member', 'viewer']);
  });

  it('offers Owner to an owner', async () => {
    const { dialog } = await render();
    expect(dialog.roles()).toContain('owner');
  });

  it('defaults to the member role and the inviter language', async () => {
    const { dialog } = await render(fakeAuth({ ...ME, user: { ...ME.user, locale: 'en' } }));
    expect(dialog.model()).toEqual({ email: '', role: 'member', locale: 'en', personId: '' });
  });

  it('keeps the dialog open with the error when the person is already invited', async () => {
    const auth = fakeAuth();
    auth.invite.mockImplementation(() =>
      Promise.reject(new AuthError('USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION')),
    );
    const { el, fixture, close } = await render(auth);
    const input = el.querySelector('[data-test="email"]') as HTMLInputElement;
    input.value = 'bob@example.test';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    (el.querySelector('[data-test="send"]') as HTMLElement).click();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
    expect(auth.invite).toHaveBeenCalledWith({
      email: 'bob@example.test',
      role: 'member',
      locale: 'ru',
    });
    expect(el.querySelector('[data-test="error"]')?.textContent).toContain(
      errorText('ru')['USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION'],
    );
    expect(close).not.toHaveBeenCalled();
  });

  describe('whose card it is', () => {
    const sent = { email: 'bob@example.test', role: 'member', locale: 'ru' };

    it('offers a new card first, then the living who have no account', async () => {
      const { select } = await render();
      expect(Array.from(select().options, (o) => o.textContent?.trim())).toEqual([
        'Создать новую карточку',
        'Тётя Валя',
        'Юра',
      ]);
      expect(select().value).toBe('');
    });

    it('sends the chosen card', async () => {
      const { auth, pick, send, close } = await render();
      await pick('p-yura');
      await send();
      expect(auth.invite).toHaveBeenCalledWith({ ...sent, personId: 'p-yura' });
      expect(close).toHaveBeenCalledWith(true);
    });

    it('sends none for a new card', async () => {
      const { auth, pick, send } = await render();
      await pick('p-yura');
      await pick('');
      await send();
      expect(auth.invite).toHaveBeenCalledWith(sent);
    });

    it('starts with the card it was opened for', async () => {
      const { auth, select, send } = await render(undefined, undefined, undefined, 'p-valya');
      expect(select().value).toBe('p-valya');
      await send();
      expect(auth.invite).toHaveBeenCalledWith({ ...sent, personId: 'p-valya' });
    });

    it.each(['p-anna', 'gone'])('starts with a new card when %s is not free', async (id) => {
      const { auth, select, send } = await render(undefined, undefined, undefined, id);
      expect(select().value).toBe('');
      await send();
      expect(auth.invite).toHaveBeenCalledWith(sent);
    });

    it('the list failing to load does not stop an invitation, and can be read again', async () => {
      const people = fakePeople();
      people.list.mockRejectedValueOnce(new Error('offline'));
      const r = await render(undefined, undefined, people, 'p-valya');
      expect(r.select().value).toBe('');
      expect(r.el.querySelector('[data-test="people-error"]')).not.toBeNull();
      (r.el.querySelector('[data-test="people-retry"]') as HTMLElement).click();
      await r.settle();
      expect(r.el.querySelector('[data-test="people-error"]')).toBeNull();
      expect(r.select().value).toBe('p-valya');
      r.people.list.mockRejectedValue(new Error('offline'));
      await r.send();
      expect(r.close).toHaveBeenCalledWith(true);
    });

    it('sends while the list has failed', async () => {
      const people = fakePeople();
      people.list.mockRejectedValue(new Error('offline'));
      const r = await render(undefined, undefined, people, 'p-valya');
      await r.send();
      expect(r.auth.invite).toHaveBeenCalledWith(sent);
      expect(r.close).toHaveBeenCalledWith(true);
    });

    it('sent before the list is there, it still carries the card', async () => {
      const people = fakePeople();
      const list = later<{ people: typeof PEOPLE }>();
      people.list.mockReturnValueOnce(list.promise);
      const r = await render(undefined, undefined, people, 'p-valya');
      await r.send();
      expect(r.auth.invite).not.toHaveBeenCalled();
      list.resolve({ people: PEOPLE });
      await r.settle();
      expect(r.auth.invite).toHaveBeenCalledWith({ ...sent, personId: 'p-valya' });
      expect(r.close).toHaveBeenCalledWith(true);
    });

    it('sent before the list fails, it waits for another press', async () => {
      const people = fakePeople();
      const list = later<{ people: typeof PEOPLE }>();
      people.list.mockReturnValueOnce(list.promise);
      const r = await render(undefined, undefined, people, 'p-valya');
      await r.send();
      list.reject(new Error('offline'));
      await r.settle();
      expect(r.auth.invite).not.toHaveBeenCalled();
      expect(r.el.querySelector('[data-test="people-error"]')).not.toBeNull();
      await r.send();
      expect(r.auth.invite).toHaveBeenCalledWith(sent);
    });

    it('says a card was taken meanwhile and reads the list again', async () => {
      const auth = fakeAuth();
      auth.invite.mockRejectedValueOnce(new AuthError('PERSON_NOT_FREE'));
      const people = fakePeople();
      const r = await render(auth, undefined, people);
      await r.pick('p-yura');
      people.list.mockResolvedValue({ people: PEOPLE.filter((p) => p.id !== 'p-yura') });
      await r.send();
      expect(r.el.querySelector('[data-test="error"]')?.textContent).toContain(
        familyText('ru').errors['PERSON_NOT_FREE'],
      );
      expect(people.list).toHaveBeenCalledTimes(2);
      expect(r.close).not.toHaveBeenCalled();
      expect(r.select().value).toBe('');
      expect(r.dialog.model().personId).toBe('');
    });
  });

  describe('what the family already sees', () => {
    const some = { photos: 12, documents: 0, albums: 1, trash: 0, canHide: true };

    it('is not asked for while there are others in the family', async () => {
      const { api, el } = await render();
      expect(api.shown).not.toHaveBeenCalled();
      expect(el.querySelector('sk-shown-note')).toBeNull();
    });

    it.each([
      ['is loading', () => new Promise<never>(() => undefined)],
      ['failed to load', () => Promise.reject(new Error('offline'))],
      ['is shown', async () => some],
    ] as const)('does not hold the invitation back while it %s', async (_, shown) => {
      const api = fakeApi();
      api.shown.mockImplementation(shown);
      const { el, auth, close, send } = await render(fakeAuth(ALONE), api);
      expect(el.querySelector('sk-shown-note')).not.toBeNull();
      await send();
      expect(auth.invite).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledWith(true);
    });

    it('still says so when somebody joined while it was being changed', async () => {
      const api = fakeApi();
      api.shown.mockImplementation(async () => some);
      api.hideShown.mockImplementation(() => Promise.reject({ error: { code: 'NOT_ALONE' } }));
      const auth = fakeAuth(ALONE);
      auth.refresh.mockImplementation(async () => {
        auth.state.set(ME);
        return undefined;
      });
      const { el, fixture } = await render(auth, api);
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
      (el.querySelector('[data-test="shown-hide"]') as HTMLElement).click();
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
      expect(auth.personal()).toBe(false);
      expect(el.querySelector('[data-test="shown-error"]')?.textContent).toContain(
        'К вам только что присоединились',
      );
    });
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/invite.dialog.html`)).toBe('');
  });
});
