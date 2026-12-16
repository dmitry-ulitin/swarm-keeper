import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it } from 'vitest';
import { LeaveDialog, type LeaveDialogData } from './leave.dialog';
import { FEATURE, fileLoader, literalText } from './testing';

async function render(data: LeaveDialogData) {
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('settings'),
      { provide: MAT_DIALOG_DATA, useValue: data },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const fixture = TestBed.createComponent(LeaveDialog);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

describe('LeaveDialog', () => {
  it('names the family, the private files and the date', async () => {
    const el = await render({
      family: 'Ивановы',
      privateFiles: 3,
      filesDeleteAt: '2027-01-15T10:00:00.000Z',
    });
    expect(el.textContent).toContain('Ивановы');
    expect(el.querySelector('[data-test="leave-files"]')?.textContent).toContain('3');
    expect(el.querySelector('[data-test="leave-files"]')?.textContent).toContain('15 января 2027');
  });

  it('with no private files the count line is left out', async () => {
    const el = await render({
      family: 'Ивановы',
      privateFiles: 0,
      filesDeleteAt: '2027-01-15T10:00:00.000Z',
    });
    expect(el.querySelector('[data-test="leave-files"]')).toBeNull();
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/leave.dialog.html`)).toBe('');
  });
});
