import { TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthError, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import { FamilyApi } from '../data-access';
import { InviteDialog } from './invite.dialog';
import {
  ALONE,
  FEATURE,
  ME,
  errorText,
  fakeApi,
  fakeAuth,
  fileLoader,
  literalText,
} from './testing';

async function render(auth = fakeAuth(), api = fakeApi()) {
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('family'),
      { provide: AuthService, useValue: auth },
      { provide: FamilyApi, useValue: api },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const fixture = TestBed.createComponent(InviteDialog);
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const dialog = fixture.componentInstance as unknown as {
    roles: () => string[];
    model: () => { email: string; role: string; locale: string };
  };
  const send = async () => {
    const input = el.querySelector('[data-test="email"]') as HTMLInputElement;
    input.value = 'bob@example.test';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    (el.querySelector('[data-test="send"]') as HTMLElement).click();
    await fixture.whenStable();
  };
  return { auth, api, close, fixture, el, dialog, send };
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
    expect(dialog.model()).toEqual({ email: '', role: 'member', locale: 'en' });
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
