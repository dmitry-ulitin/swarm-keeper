import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppearanceService } from '../appearance.service';
import { AUTH_CLIENT, type AuthClientPort } from './auth-client';
import { AuthError, AuthService } from './auth.service';

import { ME, fail, fakeClient, ok, organization, twoFactor } from './testing';

describe('AuthService', () => {
  let http: HttpTestingController;

  function setup(client: AuthClientPort = fakeClient()) {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AUTH_CLIENT, useValue: client },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    return TestBed.inject(AuthService);
  }

  beforeEach(() => TestBed.resetTestingModule());

  it('loads /me into signals and applies the language and size', async () => {
    const auth = setup();
    const done = auth.refresh();
    http.expectOne('/api/v1/me').flush(ME);
    await done;
    expect(auth.signedIn()).toBe(true);
    expect(auth.permissions()).toEqual(['asset:read', 'asset:create']);
    expect(auth.activeFamily()?.name).toBe('Ивановы');
    const appearance = TestBed.inject(AppearanceService);
    expect(appearance.lang()).toBe('ru');
    expect(appearance.uiSize()).toBe('large');
  });

  it('is signed out after a 401', async () => {
    const auth = setup();
    const done = auth.refresh();
    http
      .expectOne('/api/v1/me')
      .flush({ code: 'UNAUTHENTICATED', params: {} }, { status: 401, statusText: 'Unauthorized' });
    await done;
    expect(auth.signedIn()).toBe(false);
  });

  it('reports a second factor after a password', async () => {
    const auth = setup(
      fakeClient({
        signIn: { passkey: () => ok({}), email: () => ok({ twoFactorRedirect: true }) },
      }),
    );
    await expect(auth.signInPassword('a@example.test', 'x')).resolves.toBe('two-factor');
  });

  it('rejects with the error code', async () => {
    const auth = setup(
      fakeClient({
        signIn: { passkey: () => ok({}), email: () => fail('INVALID_EMAIL_OR_PASSWORD') },
      }),
    );
    const error = await auth.signInPassword('a@example.test', 'x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).code).toBe('INVALID_EMAIL_OR_PASSWORD');
  });

  it('lists passkeys oldest first, whatever order the server gives', async () => {
    const key = (id: string, createdAt: string) => ({ id, name: id, createdAt });
    const auth = setup(
      fakeClient({
        passkey: {
          listUserPasskeys: () =>
            ok([key('new', '2026-12-22T10:00:01.000Z'), key('old', '2026-12-22T10:00:00.000Z')]),
        },
      }),
    );
    expect((await auth.listPasskeys()).map((k) => k.id)).toEqual(['old', 'new']);
  });

  it('signs up with a passkey, sending the invitation context, then loads /me', async () => {
    let seen: unknown;
    const auth = setup(
      fakeClient({ passkey: { addPasskey: (opts: unknown) => ((seen = opts), ok({})) } }),
    );
    const done = auth.signUpPasskey({ invitationId: 'i1', name: 'Валя', locale: 'ru' });
    await new Promise((resolve) => setTimeout(resolve));
    http.expectOne('/api/v1/me').flush(ME);
    await done;
    expect(seen).toEqual({
      context: JSON.stringify({ invitation: 'i1', name: 'Валя', locale: 'ru' }),
      createSession: true,
    });
    expect(auth.signedIn()).toBe(true);
  });

  describe('/me errors', () => {
    async function signedIn(auth: AuthService) {
      const done = auth.refresh();
      http.expectOne('/api/v1/me').flush(ME);
      await done;
    }

    it('keeps the session after a server error and reports it', async () => {
      const auth = setup();
      await signedIn(auth);
      const done = auth.refresh();
      http.expectOne('/api/v1/me').flush({}, { status: 500, statusText: 'Server Error' });
      await done;
      expect(auth.signedIn()).toBe(true);
      expect(auth.loadError()).toBe(true);
    });

    it('signs out on a 401 after being signed in', async () => {
      const auth = setup();
      await signedIn(auth);
      expect(auth.loadError()).toBe(false);
      const done = auth.refresh();
      http.expectOne('/api/v1/me').flush({}, { status: 401, statusText: 'Unauthorized' });
      await done;
      expect(auth.signedIn()).toBe(false);
      expect(auth.loadError()).toBe(false);
    });
  });

  describe('family invitations', () => {
    const ROW = {
      id: 'i1',
      email: 'bob@example.test',
      role: 'member',
      status: 'pending',
      locale: 'en',
    };
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();

    async function withFamily(client: AuthClientPort) {
      const auth = setup(client);
      const done = auth.refresh();
      http.expectOne('/api/v1/me').flush(ME);
      await done;
      return auth;
    }

    it('resends a valid invitation with resend: true and never cancels', async () => {
      const inviteMember = vi.fn(() => ok({}));
      const cancelInvitation = vi.fn(() => ok({}));
      const auth = await withFamily(
        fakeClient({ organization: organization({ inviteMember, cancelInvitation }) }),
      );
      await auth.resendInvitation({ ...ROW, expiresAt: future });
      expect(inviteMember).toHaveBeenCalledTimes(1);
      expect(inviteMember).toHaveBeenCalledWith({
        email: 'bob@example.test',
        role: 'member',
        organizationId: 'f1',
        locale: 'en',
        resend: true,
      });
      expect(cancelInvitation).not.toHaveBeenCalled();
    });

    it("keeps the invitation's interface size and language", async () => {
      const inviteMember = vi.fn<(input: object) => ReturnType<typeof ok>>(() => ok({}));
      const auth = await withFamily(fakeClient({ organization: organization({ inviteMember }) }));
      await auth.resendInvitation({ ...ROW, locale: 'ru', uiSize: 'large', expiresAt: future });
      expect(inviteMember).toHaveBeenCalledWith(
        expect.objectContaining({ locale: 'ru', uiSize: 'large' }),
      );
    });

    it.each([
      ['a valid', future],
      ['an expired', past],
    ])('keeps the card of %s invitation', async (_, expiresAt) => {
      const inviteMember = vi.fn<(input: object) => ReturnType<typeof ok>>(() => ok({}));
      const auth = await withFamily(fakeClient({ organization: organization({ inviteMember }) }));
      await auth.resendInvitation({ ...ROW, personId: 'p1', expiresAt });
      expect(inviteMember).toHaveBeenCalledTimes(1);
      expect(inviteMember).toHaveBeenCalledWith(expect.objectContaining({ personId: 'p1' }));
    });

    it('sends an expired invitation without its card once that is taken', async () => {
      const inviteMember = vi.fn((input: object) =>
        'personId' in input ? fail('PERSON_NOT_FREE') : ok({}),
      );
      const cancelInvitation = vi.fn(() => ok({}));
      const auth = await withFamily(
        fakeClient({ organization: organization({ inviteMember, cancelInvitation }) }),
      );
      await auth.resendInvitation({ ...ROW, personId: 'p1', expiresAt: past });
      expect(inviteMember).toHaveBeenCalledTimes(2);
      expect(cancelInvitation).toHaveBeenCalledTimes(1);
    });

    it('invites with a card, and without one', async () => {
      const inviteMember = vi.fn(() => ok({}));
      const auth = await withFamily(fakeClient({ organization: organization({ inviteMember }) }));
      const input = { email: 'bob@example.test', role: 'member', locale: 'en' };
      await auth.invite({ ...input, personId: 'p1' });
      expect(inviteMember).toHaveBeenLastCalledWith({
        ...input,
        personId: 'p1',
        organizationId: 'f1',
      });
      await auth.invite(input);
      expect(inviteMember).toHaveBeenLastCalledWith({ ...input, organizationId: 'f1' });
    });

    it('replaces an expired invitation with a new one, then cancels the old', async () => {
      const calls: string[] = [];
      const inviteMember = vi.fn((input: object) => {
        calls.push('invite');
        expect(input).not.toHaveProperty('resend');
        return ok({});
      });
      const cancelInvitation = vi.fn(() => {
        calls.push('cancel');
        return ok({});
      });
      const auth = await withFamily(
        fakeClient({ organization: organization({ inviteMember, cancelInvitation }) }),
      );
      await auth.resendInvitation({ ...ROW, expiresAt: past });
      expect(calls).toEqual(['invite', 'cancel']);
      expect(cancelInvitation).toHaveBeenCalledWith({ invitationId: 'i1' });
    });

    it('still resolves when cancelling the expired invitation fails', async () => {
      const auth = await withFamily(
        fakeClient({ organization: organization({ cancelInvitation: () => fail('FORBIDDEN') }) }),
      );
      await expect(auth.resendInvitation({ ...ROW, expiresAt: past })).resolves.toBeUndefined();
    });

    it('rejects with the code when the invitation cannot be sent', async () => {
      const auth = await withFamily(
        fakeClient({
          organization: organization({ inviteMember: () => fail('TWO_FACTOR_REQUIRED') }),
        }),
      );
      await expect(auth.resendInvitation({ ...ROW, expiresAt: future })).rejects.toEqual(
        new AuthError('TWO_FACTOR_REQUIRED'),
      );
    });
  });

  describe('a personal archive', () => {
    const family = (id: string, memberCount: number) => ({
      id,
      name: id,
      role: 'owner',
      memberCount,
    });

    async function loaded(me: Partial<typeof ME>) {
      const auth = setup();
      const done = auth.refresh();
      http.expectOne('/api/v1/me').flush({ ...ME, ...me });
      await done;
      return auth;
    }

    it.each([
      ['alone in it', [family('f1', 1)], 'f1', true],
      ['with one more person', [family('f1', 2)], 'f1', false],
      ['without a family', [], null, false],
      ['alone in the active one of two', [family('f1', 1), family('f2', 3)], 'f1', true],
      ['alone in the other one of two', [family('f1', 1), family('f2', 3)], 'f2', false],
    ])('goes by the active family: %s', async (_name, families, activeFamilyId, personal) => {
      const auth = await loaded({ families, activeFamilyId });
      expect(auth.personal()).toBe(personal);
    });

    it('names those who joined, and forgets them once they were read', async () => {
      const auth = await loaded({ newcomers: ['Анна'] });
      expect(auth.newcomers()).toEqual(['Анна']);
      const done = auth.newcomersSeen();
      http
        .expectOne({ method: 'POST', url: '/api/v1/family/newcomers/seen' })
        .flush(null, { status: 204, statusText: 'No Content' });
      await vi.waitFor(() => http.expectOne('/api/v1/me').flush(ME));
      await done;
      expect(auth.newcomers()).toEqual([]);
    });

    it('is read again at most once in the time given, failed attempts included', async () => {
      const auth = await loaded({ families: [family('f1', 1)] });
      const now = vi.spyOn(Date, 'now');
      const start = Date.now();
      now.mockReturnValue(start + 59_000);
      await auth.refreshIfOlder(60_000);
      http.expectNone('/api/v1/me');
      now.mockReturnValue(start + 61_000);
      const done = auth.refreshIfOlder(60_000);
      http.expectOne('/api/v1/me').error(new ProgressEvent('offline'));
      await done;
      await auth.refreshIfOlder(60_000);
      http.expectNone('/api/v1/me');
      now.mockRestore();
    });

    it.each([0, 503])('stays when reading it again fails with %s', async (status) => {
      const auth = await loaded({ families: [family('f1', 1)] });
      const before = auth.me();
      const done = auth.refresh();
      const req = http.expectOne('/api/v1/me');
      if (status === 0) req.error(new ProgressEvent('offline'));
      else req.flush(null, { status, statusText: 'No' });
      await done;
      expect(auth.me()).toBe(before);
      expect(auth.personal()).toBe(true);
      expect(auth.signedIn()).toBe(true);
    });
  });

  describe('switching the family', () => {
    const second = { id: 'f2', name: 'Петровы', role: 'viewer', memberCount: 3 };
    const both = { ...ME, families: [...ME.families, second] };

    it('sets the active family, then reloads /me', async () => {
      const setActive = vi.fn(() => ok({}));
      const auth = setup(fakeClient({ organization: organization({ setActive }) }));
      const done = auth.switchFamily('f2');
      await vi.waitFor(() => http.expectOne('/api/v1/me').flush({ ...both, activeFamilyId: 'f2' }));
      await done;
      expect(setActive).toHaveBeenCalledWith({ organizationId: 'f2' });
      expect(auth.activeFamily()?.name).toBe('Петровы');
    });

    it('does not settle for a /me asked before the switch', async () => {
      const auth = setup();
      void auth.refresh();
      const early = http.expectOne('/api/v1/me');
      const done = auth.switchFamily('f2');
      await new Promise((resolve) => setTimeout(resolve));
      early.flush(both);
      await vi.waitFor(() => http.expectOne('/api/v1/me').flush({ ...both, activeFamilyId: 'f2' }));
      await done;
      expect(auth.activeFamily()?.id).toBe('f2');
    });

    it('rejects when the server refuses, and when /me cannot be read afterwards', async () => {
      const setActive = vi.fn(() => fail('FORBIDDEN'));
      const refused = setup(fakeClient({ organization: organization({ setActive }) }));
      await expect(refused.switchFamily('f2')).rejects.toBeInstanceOf(AuthError);
      TestBed.resetTestingModule();
      const unread = setup();
      const done = unread.switchFamily('f2');
      const failed = expect(done).rejects.toBeInstanceOf(AuthError);
      await vi.waitFor(() =>
        http.expectOne('/api/v1/me').flush(null, { status: 500, statusText: 'Server Error' }),
      );
      await failed;
    });
  });

  describe('two-factor', () => {
    it('starts 2FA with the password and returns the URI and codes', async () => {
      const enable = vi.fn(() =>
        ok({ totpURI: 'otpauth://totp/x?secret=ABC', backupCodes: ['a', 'b'] }),
      );
      const auth = setup(fakeClient({ twoFactor: twoFactor({ enable }) }));
      await expect(auth.startTwoFactor('secret password')).resolves.toEqual({
        totpURI: 'otpauth://totp/x?secret=ABC',
        backupCodes: ['a', 'b'],
      });
      expect(enable).toHaveBeenCalledWith({ password: 'secret password' });
    });

    it('reloads /me after disabling 2FA', async () => {
      const auth = setup();
      const done = auth.disableTwoFactor('secret password');
      await new Promise((resolve) => setTimeout(resolve));
      http.expectOne('/api/v1/me').flush(ME);
      await done;
      expect(auth.signedIn()).toBe(true);
    });
  });

  it('reports a sign-up whose sign-in failed as SIGNED_UP_SIGN_IN_FAILED', async () => {
    const auth = setup(
      fakeClient({
        signIn: { passkey: () => ok({}), email: () => fail('TOO_MANY_REQUESTS') },
      }),
    );
    await expect(
      auth.signUpPassword({
        invitationId: 'i1',
        email: 'valya@example.test',
        name: 'Валя',
        password: 'correct horse battery',
        locale: 'ru',
      }),
    ).rejects.toEqual(new AuthError('SIGNED_UP_SIGN_IN_FAILED'));
  });

  it('keeps the sign-up error when the account was not created', async () => {
    const auth = setup(fakeClient({ signUp: { email: () => fail('INVITE_REQUIRED') } }));
    await expect(
      auth.signUpPassword({
        invitationId: 'i1',
        email: 'valya@example.test',
        name: 'Валя',
        password: 'correct horse battery',
        locale: 'ru',
      }),
    ).rejects.toEqual(new AuthError('INVITE_REQUIRED'));
  });
});
