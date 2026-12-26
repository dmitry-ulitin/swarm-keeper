import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import { SettingsApi } from '../data-access';
import { ProfilePage } from './profile.page';
import { FEATURE, ME, errorText, fakeAuth, fileLoader, literalText, settingsText } from './testing';

async function render(api = fakeApi(), personId: string | null = 'p1') {
  const auth = fakeAuth({ ...ME, personId, user: { ...ME.user, name: 'Мария' } });
  const snack = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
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
    setProfile: vi.fn(async (input: { name?: string }) => ({ name: input.name ?? 'Мария' })),
  };
}

describe('ProfilePage', () => {
  it('shows the name from /me and nothing else to fill in', async () => {
    const { el, input, save } = await render();
    expect(input('profile-name').value).toBe('Мария');
    expect(el.querySelectorAll('input')).toHaveLength(1);
    expect(save().disabled).toBe(true);
  });

  it('leads to the card, where the rest about the person is', async () => {
    const { el, auth } = await render();
    const link = () => el.querySelector('[data-test="my-card"]');
    expect(link()?.getAttribute('href')).toBe('/people/p1');
    expect(link()?.textContent?.trim()).toBe('Моя карточка');
    auth.state.set({ ...ME, personId: null });
    await new Promise((resolve) => setTimeout(resolve));
    expect(link()).toBeNull();
  });

  it('saves the trimmed name', async () => {
    const r = await render();
    await r.type('profile-name', '  Мария Иванова ');
    await r.click(r.save());
    expect(r.api.setProfile).toHaveBeenCalledWith({ name: 'Мария Иванова' });
    expect(r.auth.refresh).toHaveBeenCalled();
    expect(r.snack).toHaveBeenCalledWith(
      settingsText('ru')['profile']!['saved'],
      undefined,
      expect.anything(),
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
    const r = await render(api);
    await r.type('profile-name', 'Мария И.');
    await r.click(r.save());
    expect(r.snack).toHaveBeenCalledWith(errorText('ru')['UNKNOWN'], undefined, expect.anything());
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/profile.page.html`)).toBe('');
  });
});
