import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import { SettingsApi } from '../data-access';
import { AppearancePage } from './appearance.page';
import { FEATURE, fileLoader, literalText, settingsText } from './testing';

async function render(fail = false) {
  const snack = vi.fn();
  const api = {
    setPreferences: vi.fn(async (input: object) => {
      if (fail) throw new Error('down');
      return { locale: 'en', uiSize: 'compact', ...input };
    }),
  };
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('settings'),
      { provide: SettingsApi, useValue: api },
      { provide: MatSnackBar, useValue: { open: snack } },
    ],
  });
  const appearance = TestBed.inject(AppearanceService);
  appearance.setLang('en');
  appearance.setUiSize('compact');
  const fixture = TestBed.createComponent(AppearancePage);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const click = async (selector: string) => {
    (el.querySelector(`${selector} button`) as HTMLElement).click();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  return { api, snack, appearance, el, click };
}

describe('AppearancePage', () => {
  it('switching to Русский applies at once and saves', async () => {
    const r = await render();
    await r.click('[data-test="lang-ru"]');
    expect(r.appearance.lang()).toBe('ru');
    expect(r.api.setPreferences).toHaveBeenCalledWith({ locale: 'ru' });
  });

  it('large size applies and saves', async () => {
    const r = await render();
    await r.click('[data-test="size-large"]');
    expect(r.appearance.uiSize()).toBe('large');
    expect(r.api.setPreferences).toHaveBeenCalledWith({ uiSize: 'large' });
  });

  it('a failed save switches back and says so', async () => {
    const r = await render(true);
    await r.click('[data-test="lang-ru"]');
    expect(r.appearance.lang()).toBe('en');
    expect(r.snack).toHaveBeenCalledWith(
      settingsText('en')['appearance']!['saveFailed'],
      undefined,
      expect.anything(),
    );
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/appearance.page.html`)).toBe('');
  });
});
