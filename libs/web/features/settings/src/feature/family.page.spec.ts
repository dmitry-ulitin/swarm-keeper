import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { SettingsApi } from '../data-access';
import { FamilyPage } from './family.page';
import { LeaveDialog } from './leave.dialog';
import { FEATURE, ME, fakeAuth, fileLoader, literalText } from './testing';

const PREVIEW = { privateFiles: 3, lastOwner: false, filesDeleteAt: '2027-01-15T10:00:00.000Z' };

async function render(preview = PREVIEW, confirm = true) {
  const auth = fakeAuth({
    ...ME,
    role: 'member',
    families: [{ id: 'f1', name: 'Ивановы', role: 'member' }],
  });
  const api = {
    leavePreview: vi.fn(async () => preview),
    leave: vi.fn(async () => ({ left: true, filesDeleteAt: preview.filesDeleteAt })),
  };
  const open = vi.fn(() => ({ afterClosed: () => of(confirm) }));
  const snack = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('settings'),
      { provide: AuthService, useValue: auth },
      { provide: SettingsApi, useValue: api },
      { provide: MatDialog, useValue: { open } },
      { provide: MatSnackBar, useValue: { open: snack } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(FamilyPage);
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  return { auth, api, open, snack, navigate, el, settle };
}

describe('FamilyPage', () => {
  it('shows the family name and the role', async () => {
    const { el } = await render();
    expect(el.querySelector('[data-test="family-name"]')?.textContent).toContain('Ивановы');
    expect(el.querySelector('[data-test="family-role"]')?.textContent).toContain('Участник');
  });

  it('Leave shows the preview, then leaves, reloads /me and goes home', async () => {
    const r = await render();
    (r.el.querySelector('[data-test="leave"]') as HTMLElement).click();
    await r.settle();
    expect(r.open).toHaveBeenCalledWith(
      LeaveDialog,
      expect.objectContaining({
        data: expect.objectContaining({ family: 'Ивановы', privateFiles: 3 }),
      }),
    );
    expect(r.api.leave).toHaveBeenCalled();
    expect(r.auth.refresh).toHaveBeenCalled();
    expect(r.navigate).toHaveBeenCalledWith('/');
  });

  it('declining leaves nothing', async () => {
    const r = await render(PREVIEW, false);
    (r.el.querySelector('[data-test="leave"]') as HTMLElement).click();
    await r.settle();
    expect(r.api.leave).not.toHaveBeenCalled();
  });

  it('the last owner sees the note, not the button', async () => {
    const { el } = await render({ ...PREVIEW, lastOwner: true });
    expect(el.querySelector('[data-test="leave"]')).toBeNull();
    expect(el.querySelector('[data-test="last-owner"]')).not.toBeNull();
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/family.page.html`)).toBe('');
  });
});
