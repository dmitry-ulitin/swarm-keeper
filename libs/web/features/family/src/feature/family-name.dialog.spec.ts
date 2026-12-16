import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import { FamilyNameDialog } from './family-name.dialog';
import { FEATURE, fileLoader, literalText } from './testing';

async function render(name = 'Ивановы') {
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('family'),
      { provide: MAT_DIALOG_DATA, useValue: { name } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const fixture = TestBed.createComponent(FamilyNameDialog);
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const input = el.querySelector<HTMLInputElement>('[data-test="family-name-input"]')!;
  const save = () => el.querySelector<HTMLButtonElement>('[data-test="save-family-name"]')!;
  const type = async (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };
  return { close, el, input, save, type };
}

describe('FamilyNameDialog', () => {
  it('starts with the current name', async () => {
    const { input } = await render();
    expect(input.value).toBe('Ивановы');
  });

  it('Save stays disabled for blank, over-long or unchanged names', async () => {
    const { save, type } = await render();
    expect(save().disabled).toBe(true);
    await type('   ');
    expect(save().disabled).toBe(true);
    await type('x'.repeat(101));
    expect(save().disabled).toBe(true);
    await type(' Ивановы ');
    expect(save().disabled).toBe(true);
    await type('Петровы');
    expect(save().disabled).toBe(false);
  });

  it('closes with the trimmed name', async () => {
    const { close, save, type } = await render();
    await type('  Петровы ');
    save().click();
    expect(close).toHaveBeenCalledWith('Петровы');
  });

  it('Cancel closes with nothing', async () => {
    const { close, el } = await render();
    el.querySelector<HTMLButtonElement>('[data-test="cancel-family-name"]')!.click();
    expect(close).toHaveBeenCalledWith(undefined);
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/family-name.dialog.html`)).toBe('');
  });
});
