import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TRANSLOCO_LOADER, type Translation, provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { type Observable, Subject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { Router } from '@angular/router';
import { FamilyApi, MembersApi } from '../data-access';
import { ConfirmDialog } from './confirm.dialog';
import { InviteDialog } from './invite.dialog';
import { RoleDialog } from './role.dialog';
import { FamilyNameDialog } from './family-name.dialog';
import { FamilyPage } from './family.page';
import { LeaveDialog } from './leave.dialog';
import {
  ALONE,
  FEATURE,
  ME,
  PREVIEW,
  VIEWER,
  errorText,
  fakeApi,
  familyText,
  fakeAuth,
  fileLoader,
  literalText,
} from './testing';

async function render(
  auth = fakeAuth(),
  dialogResult: unknown = true,
  api = fakeApi(),
  at = '/settings/family',
  texts?: (path: string) => Observable<Translation>,
) {
  const open = vi.fn(() => ({ afterClosed: () => of(dialogResult) }));
  const snack = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter(
        [{ path: 'settings/family', component: FamilyPage }],
        withComponentInputBinding(),
      ),
      provideIcons(),
      texts ? { provide: TRANSLOCO_LOADER, useValue: { getTranslation: texts } } : fileLoader,
      provideTranslocoScope('family'),
      { provide: AuthService, useValue: auth },
      { provide: MatDialog, useValue: { open } },
      { provide: MatSnackBar, useValue: { open: snack } },
      { provide: MembersApi, useValue: api },
      { provide: FamilyApi, useValue: api },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const harness = await RouterTestingHarness.create(at);
  const fixture = harness.fixture;
  const url = () => TestBed.inject(Router).url;
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  // From here on nothing leaves the page.
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const el = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  const click = async (target: Element | null) => {
    (target as HTMLElement).click();
    await settle();
  };
  return { auth, api, open, snack, navigate, url, settle, fixture, el, click };
}

const text = familyText('ru');

describe('FamilyPage', () => {
  it('names the family and lists members and pending invitations only', async () => {
    const { el } = await render();
    expect(el.querySelector('[data-test="family-name"]')?.textContent).toContain('Ивановы');
    expect(el.querySelector('[data-test="family-role"]')?.textContent).toContain('Владелец');
    expect(el.querySelectorAll('[data-test="member"]')).toHaveLength(2);
    expect(el.querySelectorAll('[data-test="invitation"]')).toHaveLength(2);
  });

  describe('in a personal archive', () => {
    const q = (el: HTMLElement, hook: string) => el.querySelector(`[data-test="${hook}"]`);

    it('has the name, its pencil and the invitations, and nothing of members or leaving', async () => {
      const { el, api } = await render(fakeAuth(ALONE));
      expect(q(el, 'family-name')?.textContent).toContain('Ивановы');
      expect(q(el, 'edit-family-name')).not.toBeNull();
      expect(q(el, 'invite')).not.toBeNull();
      expect(el.querySelectorAll('[data-test="invitation"]')).toHaveLength(2);
      for (const hook of ['family-role', 'member', 'leave', 'last-owner', 'members-error']) {
        expect(q(el, hook), hook).toBeNull();
      }
      expect(el.querySelectorAll('.section')).toHaveLength(1);
      expect(api.list).not.toHaveBeenCalled();
      expect(api.leavePreview).not.toHaveBeenCalled();
    });

    it('asks who is in the family when the tab opens, and lists them once somebody is', async () => {
      const { el, api, auth, fixture } = await render(fakeAuth(ALONE));
      expect(auth.refresh).toHaveBeenCalledTimes(1);
      auth.state.set(ME);
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
      expect(api.list).toHaveBeenCalledTimes(1);
      expect(el.querySelectorAll('[data-test="member"]')).toHaveLength(2);
      expect(q(el, 'family-role')).not.toBeNull();
      expect(q(el, 'leave')).not.toBeNull();
    });

    it('without the second factor shows the way to it instead of Invite', async () => {
      const { el } = await render(fakeAuth({ ...ALONE, twoFactorRequired: true }));
      expect(q(el, 'two-factor-note')).not.toBeNull();
      expect(q(el, 'invite')).toBeNull();
    });
  });

  it('gives the owner no menu on their own row, and one on Anna', async () => {
    const { el } = await render();
    const [self, anna] = Array.from(el.querySelectorAll('[data-test="member"]'));
    expect(self?.querySelector('[data-test="member-menu"]')).toBeNull();
    expect(anna?.querySelector('[data-test="member-menu"]')).not.toBeNull();
  });

  it('marks the expired invitation', async () => {
    const { el } = await render();
    const rows = Array.from(el.querySelectorAll('[data-test="invitation"]'));
    const late = rows.find((row) => row.textContent?.includes('late@example.test'));
    expect(late?.querySelector('[data-test="expired"]')?.textContent).toContain(
      text.invitations['expired'],
    );
  });

  async function onAnna(r: Awaited<ReturnType<typeof render>>, item: string) {
    const anna = r.el.querySelectorAll('[data-test="member"]')[1]!;
    await r.click(anna.querySelector('[data-test="member-menu"]'));
    await r.click(document.querySelector(`[data-test="${item}"]`));
  }

  it('Change role saves through the API, says so and reloads', async () => {
    const r = await render(fakeAuth(), 'admin');
    r.api.list.mockClear();
    await onAnna(r, 'change-role');
    expect(r.open).toHaveBeenCalledWith(
      RoleDialog,
      expect.objectContaining({ data: expect.objectContaining({ current: 'member' }) }),
    );
    expect(r.api.setRole).toHaveBeenCalledWith('m2', 'admin');
    expect(r.snack).toHaveBeenCalledWith('Анна: роль «Админ»', undefined, expect.anything());
    expect(r.api.list).toHaveBeenCalled();
  });

  it('closing the role dialog, or keeping the role, saves nothing', async () => {
    const r = await render(fakeAuth(), null);
    await onAnna(r, 'change-role');
    expect(r.api.setRole).not.toHaveBeenCalled();
  });

  it('LAST_OWNER shows its text', async () => {
    const api = fakeApi();
    api.setRole.mockRejectedValue({ error: { code: 'LAST_OWNER', params: {} }, status: 409 });
    const r = await render(fakeAuth(), 'admin', api);
    await onAnna(r, 'change-role');
    expect(r.snack).toHaveBeenCalledWith(
      errorText('ru')['LAST_OWNER'],
      undefined,
      expect.anything(),
    );
  });

  it('Remove asks first, then removes, says so and reloads', async () => {
    const r = await render(fakeAuth(), true);
    r.api.list.mockClear();
    await onAnna(r, 'remove-member');
    expect(r.open).toHaveBeenCalledWith(ConfirmDialog, expect.anything());
    expect(r.api.remove).toHaveBeenCalledWith('m2');
    expect(r.snack).toHaveBeenCalledWith('Анна больше не в семье', undefined, expect.anything());
    expect(r.api.list).toHaveBeenCalled();
  });

  it('declining the removal calls nothing', async () => {
    const r = await render(fakeAuth(), false);
    await onAnna(r, 'remove-member');
    expect(r.api.remove).not.toHaveBeenCalled();
  });

  it('replaces the actions with a 2FA note when 2FA is required', async () => {
    const { el } = await render(fakeAuth({ ...ME, twoFactorRequired: true }));
    expect(el.querySelector('[data-test="two-factor-note"]')).not.toBeNull();
    expect(el.querySelector('[data-test="invite"]')).toBeNull();
    expect(el.querySelector('[data-test="resend"]')).toBeNull();
    expect(el.querySelector('[data-test="cancel"]')).toBeNull();
  });

  it('opens the invite dialog', async () => {
    const { el, open, click } = await render();
    await click(el.querySelector('[data-test="invite"]'));
    expect(open).toHaveBeenCalledWith(
      InviteDialog,
      expect.objectContaining({ autoFocus: 'input' }),
    );
  });

  it('resends an expired invitation even when the old one stays, and reloads', async () => {
    const auth = fakeAuth();
    const { el, snack, click } = await render(auth);
    const rows = Array.from(el.querySelectorAll('[data-test="invitation"]'));
    const late = rows.find((row) => row.textContent?.includes('late@example.test'))!;
    auth.listInvitations.mockClear();
    await click(late.querySelector('[data-test="resend"]'));
    expect(auth.resendInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'i-expired' }),
    );
    expect(snack).toHaveBeenCalledWith(text.invitations['resent'], undefined, expect.anything());
    expect(auth.listInvitations).toHaveBeenCalled();
  });

  it('cancels an invitation after a confirm', async () => {
    const auth = fakeAuth();
    const { el, click } = await render(auth);
    await click(el.querySelector('[data-test="invitation"] [data-test="cancel"]'));
    expect(auth.cancelInvitation).toHaveBeenCalledWith('i-valid');
  });

  it('shows an error with a retry when the lists fail to load', async () => {
    const auth = fakeAuth();
    const api = fakeApi();
    api.list.mockImplementation(() => Promise.reject(new Error('down')));
    auth.listInvitations.mockImplementation(() => Promise.reject(new Error('down')));
    const { el, click } = await render(auth, true, api);
    expect(el.querySelector('[data-test="members-error"]')).not.toBeNull();
    expect(el.querySelector('[data-test="invitations-error"]')).not.toBeNull();
    api.list.mockClear();
    await click(el.querySelector('[data-test="members-error"] button'));
    expect(api.list).toHaveBeenCalled();
  });

  it('a viewer sees the members but no invitations, menus or Edit, and no invitations request', async () => {
    const auth = fakeAuth(VIEWER);
    const { el } = await render(auth);
    expect(el.querySelectorAll('[data-test="member"]')).toHaveLength(2);
    expect(el.querySelector('[data-test="member-menu"]')).toBeNull();
    expect(el.querySelector('[data-test="invite"]')).toBeNull();
    expect(el.querySelector('[data-test="invitations"]')).toBeNull();
    expect(el.querySelector('[data-test="edit-family-name"]')).toBeNull();
    expect(el.querySelector('[data-test="two-factor-note"]')).toBeNull();
    expect(auth.listInvitations).not.toHaveBeenCalled();
  });

  it('a name leads to the card, and is plain text without one', async () => {
    const { el } = await render();
    const [self, anna] = Array.from(el.querySelectorAll('[data-test="member"]'));
    const link = self!.querySelector('[data-test="member-card"]');
    expect(link?.getAttribute('href')).toBe('/people/p-owner');
    expect(link?.textContent?.trim()).toBe('Дмитрий');
    expect(anna!.querySelector('[data-test="member-card"]')).toBeNull();
    expect(anna!.querySelector('.name')?.textContent).toContain('Анна');
  });

  describe('opened to invite somebody with their card', () => {
    it('opens the dialog with it, once, and leaves the address clean', async () => {
      const r = await render(fakeAuth(), false, fakeApi(), '/settings/family?invite=p-valya');
      expect(r.open).toHaveBeenCalledTimes(1);
      expect(r.open).toHaveBeenCalledWith(
        InviteDialog,
        expect.objectContaining({ data: { personId: 'p-valya' } }),
      );
      expect(r.url()).toBe('/settings/family');
    });

    it('opens the dialog only once its texts are there', async () => {
      const loader = new Subject<Translation>();
      const r = await render(
        fakeAuth(),
        false,
        fakeApi(),
        '/settings/family?invite=p-valya',
        (path) => (path.startsWith('family/') ? loader : of({})),
      );
      expect(r.open).not.toHaveBeenCalled();
      loader.next(familyText('ru'));
      loader.complete();
      await r.settle();
      expect(r.open).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['who may not invite', VIEWER],
      ['without the second factor', { ...ME, twoFactorRequired: true }],
    ])('opens nothing for someone %s', async (_, me) => {
      const r = await render(fakeAuth(me), false, fakeApi(), '/settings/family?invite=p-valya');
      expect(r.open).not.toHaveBeenCalled();
      expect(r.url()).toBe('/settings/family');
    });

    it('Invite on the page starts with no card', async () => {
      const r = await render(fakeAuth(), false);
      expect(r.open).not.toHaveBeenCalled();
      await r.click(r.el.querySelector('[data-test="invite"]'));
      expect(r.open).toHaveBeenCalledWith(
        InviteDialog,
        expect.objectContaining({ data: { personId: null } }),
      );
    });
  });

  it('no active family shows the no-family text only', async () => {
    const auth = fakeAuth({
      ...ME,
      families: [],
      activeFamilyId: null,
      role: null,
      permissions: [],
    });
    const api = fakeApi();
    const { el } = await render(auth, true, api);
    expect(el.querySelector('[data-test="no-family"]')?.textContent).toContain(
      familyText('ru').none,
    );
    expect(el.querySelector('[data-test="member"]')).toBeNull();
    expect(api.list).not.toHaveBeenCalled();
    expect(api.leavePreview).not.toHaveBeenCalled();
  });

  it('leaving shows the preview, then leaves, reloads /me and goes home', async () => {
    const r = await render(fakeAuth(VIEWER), true);
    await r.click(r.el.querySelector('[data-test="leave"]'));
    expect(r.open).toHaveBeenCalledWith(
      LeaveDialog,
      expect.objectContaining({
        data: { family: 'Ивановы', privateFiles: 3, filesDeleteAt: PREVIEW.filesDeleteAt },
      }),
    );
    expect(r.api.leave).toHaveBeenCalled();
    expect(r.auth.refresh).toHaveBeenCalled();
    expect(r.navigate).toHaveBeenCalledWith('/');
  });

  it('declining to leave leaves nothing', async () => {
    const r = await render(fakeAuth(VIEWER), false);
    await r.click(r.el.querySelector('[data-test="leave"]'));
    expect(r.api.leave).not.toHaveBeenCalled();
  });

  it('the last owner sees the note, not the button', async () => {
    const r = await render(fakeAuth(), true, fakeApi({ ...PREVIEW, lastOwner: true }));
    expect(r.el.querySelector('[data-test="last-owner"]')).not.toBeNull();
    expect(r.el.querySelector('[data-test="leave"]')).toBeNull();
  });

  it('renaming calls the API, refreshes /me and shows the snack', async () => {
    const r = await render(fakeAuth(), 'Новое');
    await r.click(r.el.querySelector('[data-test="edit-family-name"]'));
    expect(r.open).toHaveBeenCalledWith(
      FamilyNameDialog,
      expect.objectContaining({ data: { name: 'Ивановы' } }),
    );
    expect(r.api.rename).toHaveBeenCalledWith('Новое');
    expect(r.auth.refresh).toHaveBeenCalled();
    expect(r.snack).toHaveBeenCalledWith(
      'Семья теперь называется «Новое»',
      undefined,
      expect.anything(),
    );
  });

  it('closing the rename dialog renames nothing', async () => {
    const r = await render(fakeAuth(), null);
    await r.click(r.el.querySelector('[data-test="edit-family-name"]'));
    expect(r.api.rename).not.toHaveBeenCalled();
  });

  it('a failed rename shows the error text', async () => {
    const api = fakeApi();
    api.rename.mockRejectedValue({ error: { code: 'FORBIDDEN', params: {} }, status: 403 });
    const r = await render(fakeAuth(), 'Новое', api);
    await r.click(r.el.querySelector('[data-test="edit-family-name"]'));
    expect(r.snack).toHaveBeenCalledWith(
      errorText('ru')['FORBIDDEN'],
      undefined,
      expect.anything(),
    );
  });

  it('a member sees no Edit', async () => {
    const { el } = await render(
      fakeAuth({ ...ME, role: 'member', permissions: ['asset:read', 'asset:create'] }),
    );
    expect(el.querySelector('[data-test="edit-family-name"]')).toBeNull();
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/family.page.html`)).toBe('');
  });
});
