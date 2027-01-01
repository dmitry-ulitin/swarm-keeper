import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import { SharePrivateDialog } from '../ui';
import { fileLoader } from './testing';

async function render(mode: 'add' | 'album') {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('gallery'),
      { provide: MAT_DIALOG_DATA, useValue: { count: 2, mode } },
      { provide: MatDialogRef, useValue: { close: vi.fn() } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const fixture = TestBed.createComponent(SharePrivateDialog);
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

describe('SharePrivateDialog', () => {
  it.each([
    ['add', 'Добавить'],
    ['album', 'Показать семье'],
  ] as const)('says what the family will see and has two answers: %s', async (mode, yes) => {
    const el = await render(mode);
    expect(el.querySelector('p')?.textContent?.trim()).toBe('Семья увидит 2 фото.');
    const buttons = [...el.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Отмена', yes]);
    // Focus starts on Cancel, never on the answer that shows private photos: Enter is safe.
    expect(el.querySelector('[cdkFocusInitial]')).toBe(buttons[0]);
  });
});
