import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it, vi } from 'vitest';
import { SettingsApi } from '../data-access';
import { ProfilePage } from './profile.page';
import { FEATURE, ME, errorText, fakeAuth, fileLoader, literalText, settingsText } from './testing';

async function render(birthday: string | null = '1980-12-31', api = fakeApi()) {
  const auth = fakeAuth({ ...ME, user: { ...ME.user, name: 'Мария', birthday } });
  const snack = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('settings'),
      { provide: AuthService, useValue: auth },
      { provide: SettingsApi, useValue: api },
      { provide: MatSnackBar, useValue: { open: snack } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const fixture = TestBed.createComponent(ProfilePage);
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const input = (hook: string) => el.querySelector<HTMLInputElement>(`[data-test="${hook}"]`)!;
  const save = () => el.querySelector<HTMLButtonElement>('[data-test="save-profile"]')!;
  const type = async (hook: string, value: string) => {
    input(hook).value = value;
    input(hook).dispatchEvent(new Event('input'));
    input(hook).dispatchEvent(new Event('blur'));
    await settle();
  };
  const click = async (target: HTMLElement) => {
    target.click();
    await settle();
  };
  return { auth, api, snack, el, input, save, type, click };
}

function fakeApi() {
  return {
    setProfile: vi.fn(async (input: { name?: string; birthday?: string | null }) => ({
      name: input.name ?? 'Мария',
      birthday: input.birthday ?? null,
    })),
  };
}

describe('ProfilePage', () => {
  it('shows the name and birthday from /me', async () => {
    const { input, save } = await render();
    expect(input('profile-name').value).toBe('Мария');
    expect(input('profile-birthday').value).toBe('31.12.1980');
    expect(save().disabled).toBe(true);
  });

  it('says who sees the birthday only when there is somebody to see it', async () => {
    const { el, auth } = await render();
    const hint = () => el.querySelector('mat-hint');
    expect(hint()?.textContent?.trim()).not.toBe('');
    const [family] = ME.families;
    auth.state.set({ ...ME, families: [{ ...family!, memberCount: 1 }] });
    await new Promise((resolve) => setTimeout(resolve));
    expect(hint()).toBeNull();
  });

  it('saves the trimmed name and the ISO birthday', async () => {
    const r = await render(null);
    await r.type('profile-name', '  Мария Иванова ');
    await r.type('profile-birthday', '31.12.1980');
    await r.click(r.save());
    expect(r.api.setProfile).toHaveBeenCalledWith({
      name: 'Мария Иванова',
      birthday: '1980-12-31',
    });
    expect(r.auth.refresh).toHaveBeenCalled();
    expect(r.snack).toHaveBeenCalledWith(
      settingsText('ru')['profile']!['saved'],
      undefined,
      expect.anything(),
    );
  });

  it('clearing the birthday saves null', async () => {
    const r = await render();
    await r.click(r.input('clear-birthday'));
    await r.click(r.save());
    expect(r.api.setProfile).toHaveBeenCalledWith({ name: 'Мария', birthday: null });
  });

  it('a birthday it cannot read blocks Save, says how to write it, and keeps the stored one', async () => {
    const r = await render();
    await r.type('profile-birthday', '31.13.1980');
    expect(r.save().disabled).toBe(true);
    expect(r.el.querySelector('[data-test="birthday-error"]')?.textContent).toContain(
      settingsText('ru')['profile']!['birthdayInvalid'],
    );
    await r.type('profile-name', 'Мария И.');
    expect(r.save().disabled).toBe(true);
    await r.click(r.save());
    expect(r.api.setProfile).not.toHaveBeenCalled();
  });

  it('a birthday in the future or before 1900 blocks Save and says so', async () => {
    const r = await render(null);
    await r.type('profile-birthday', '01.01.1899');
    expect(r.save().disabled).toBe(true);
    expect(r.el.querySelector('[data-test="birthday-error"]')?.textContent).toContain(
      settingsText('ru')['profile']!['birthdayRange'],
    );
  });

  it('a blank name keeps Save disabled', async () => {
    const r = await render();
    await r.type('profile-name', '   ');
    expect(r.save().disabled).toBe(true);
  });

  it('a failed save shows the error text', async () => {
    const api = fakeApi();
    api.setProfile.mockRejectedValue({
      error: { code: 'INVALID_REQUEST', params: {} },
      status: 400,
    });
    const r = await render('1980-12-31', api);
    await r.type('profile-name', 'Мария И.');
    await r.click(r.save());
    expect(r.snack).toHaveBeenCalledWith(errorText('ru')['UNKNOWN'], undefined, expect.anything());
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/profile.page.html`)).toBe('');
  });
});
