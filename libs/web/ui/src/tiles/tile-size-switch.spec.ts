import { readFileSync } from 'node:fs';
import { TestBed } from '@angular/core/testing';
import {
  TRANSLOCO_LOADER,
  type Translation,
  type TranslocoLoader,
  TranslocoService,
  provideTransloco,
} from '@jsverse/transloco';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { provideIcons } from '../icons';
import { TileSizeSwitch } from './tile-size-switch';
import { TileSizeService } from './tile-size.service';

// ng test runs from apps/web.
class FileLoader implements TranslocoLoader {
  getTranslation(lang: string) {
    return Promise.resolve(
      JSON.parse(readFileSync(`src/i18n/${lang}.json`, 'utf8')) as Translation,
    );
  }
}

async function render(lang: 'en' | 'ru') {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideIcons(),
      provideTransloco({ config: { availableLangs: ['en', 'ru'], defaultLang: lang } }),
      { provide: TRANSLOCO_LOADER, useClass: FileLoader },
    ],
  });
  TestBed.inject(TranslocoService).setActiveLang(lang);
  const fixture = TestBed.createComponent(TileSizeSwitch);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const button = (size: string) =>
    el.querySelector<HTMLButtonElement>(`[data-test="tiles-${size}"] button`)!;
  return { el, fixture, button };
}

const SIZES = ['small', 'medium', 'large'];

describe('TileSizeSwitch', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('names the group and each icon, in en and ru', async () => {
    const en = await render('en');
    expect(en.el.querySelector('mat-button-toggle-group')?.getAttribute('aria-label')).toBe(
      'Tile size',
    );
    expect(SIZES.map((size) => en.button(size).getAttribute('aria-label'))).toEqual([
      'Small',
      'Medium',
      'Large',
    ]);
    expect(en.el.textContent?.trim()).toBe('');
    const ru = await render('ru');
    expect(ru.el.querySelector('mat-button-toggle-group')?.getAttribute('aria-label')).toBe(
      'Размер плиток',
    );
    expect(SIZES.map((size) => ru.button(size).getAttribute('aria-label'))).toEqual([
      'Мелкие',
      'Средние',
      'Крупные',
    ]);
  });

  it('shows the size in use and changes it', async () => {
    const { button, fixture } = await render('en');
    expect(button('medium').getAttribute('aria-checked')).toBe('true');
    button('large').click();
    await fixture.whenStable();
    expect(TestBed.inject(TileSizeService).size()).toBe('large');
    expect(button('large').getAttribute('aria-checked')).toBe('true');
    expect(button('medium').getAttribute('aria-checked')).toBe('false');
  });
});
