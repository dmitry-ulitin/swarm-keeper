import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import { RoleDialog, type RoleDialogData } from './role.dialog';
import { FEATURE, fileLoader, literalText } from './testing';

async function render(data: RoleDialogData) {
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('family'),
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const fixture = TestBed.createComponent(RoleDialog);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const options = () =>
    Array.from(el.querySelectorAll<HTMLInputElement>('[data-test="role-option"] input'));
  return { close, fixture, el, options };
}

describe('RoleDialog', () => {
  it('an owner sees four roles with the current one chosen; an admin three', async () => {
    const owner = await render({ name: 'Анна', current: 'member', actorRole: 'owner' });
    expect(owner.options().map((o) => o.value)).toEqual(['owner', 'admin', 'member', 'viewer']);
    expect(owner.options().find((o) => o.checked)?.value).toBe('member');
    TestBed.resetTestingModule();
    const admin = await render({ name: 'Анна', current: 'member', actorRole: 'admin' });
    expect(admin.options().map((o) => o.value)).toEqual(['admin', 'member', 'viewer']);
  });

  it('Save returns the chosen role; Cancel returns nothing', async () => {
    const r = await render({ name: 'Анна', current: 'member', actorRole: 'owner' });
    r.options()[1]!.click();
    await r.fixture.whenStable();
    (r.el.querySelector('[data-test="save-role"]') as HTMLElement).click();
    expect(r.close).toHaveBeenCalledWith('admin');
    r.close.mockClear();
    (r.el.querySelector('[data-test="cancel-role"]') as HTMLElement).click();
    expect(r.close).toHaveBeenCalledWith(undefined);
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/role.dialog.html`)).toBe('');
  });
});
