import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import { LeaveAlbumsDialog } from '../ui';
import { UI, fileLoader, literalText } from './testing';

async function render(lang: 'en' | 'ru', count: number, ...titles: string[]) {
  TestBed.resetTestingModule();
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('gallery'),
      { provide: MAT_DIALOG_DATA, useValue: { count, titles } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const fixture = TestBed.createComponent(LeaveAlbumsDialog);
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  return { el, close, text: el.querySelector('p')!.textContent!.trim() };
}

describe('LeaveAlbumsDialog', () => {
  it.each([
    [1, ['Байкал'], 'Фото исчезнет из альбома «Байкал».'],
    [3, ['Байкал'], '3 фото исчезнут из альбома «Байкал».'],
    [1, ['А', 'Б'], 'Фото исчезнет из альбомов: «А», «Б».'],
    [2, ['А', 'Б', 'В', 'Г', 'Д'], '2 фото исчезнут из альбомов: «А», «Б», «В» и ещё 2.'],
  ] as const)('says in Russian that %s leave %j', async (count, titles, text) => {
    expect((await render('ru', count, ...titles)).text).toBe(text);
  });

  it.each([
    [1, ['Lake'], 'The photo will disappear from the album «Lake».'],
    [3, ['Lake'], '3 photos will disappear from the album «Lake».'],
    [2, ['A', 'B', 'C', 'D'], '2 photos will disappear from the albums «A», «B», «C» and 1 more.'],
  ] as const)('says in English that %s leave %j', async (count, titles, text) => {
    expect((await render('en', count, ...titles)).text).toBe(text);
  });

  it('starts on Cancel, and only the other button agrees', async () => {
    const { el, close } = await render('ru', 1, 'Байкал');
    const buttons = [...el.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Отмена', 'Сделать личным']);
    expect(el.querySelector('[cdkFocusInitial]')).toBe(buttons[0]);
    for (const button of buttons) button.click();
    expect(close.mock.calls.map(([answer]) => answer as unknown)).toEqual([false, true]);
  });

  it('has no literal text', () => {
    expect(literalText(`${UI}/leave-albums.dialog.html`)).toBe('');
  });
});
