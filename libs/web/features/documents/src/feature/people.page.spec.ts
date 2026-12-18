import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmPersonDeleteDialog } from '../ui';
import { PeoplePage } from './people.page';
import { FEATURE, UI, fileLoader, literalText } from './testing';

const MEMBER = ['asset:read', 'asset:create', 'asset:delete'];
const ADMIN = [...MEMBER, 'asset:manage'];
const PEOPLE = [
  { id: 'p1', name: 'Иван Петрович', documentCount: 3 },
  { id: 'p2', name: 'Мария', documentCount: 0 },
];

async function render(
  o: { permissions?: string[]; people?: typeof PEOPLE; confirm?: boolean } = {},
) {
  TestBed.resetTestingModule();
  const dialog = vi.fn(() => ({ afterClosed: () => of(o.confirm ?? true) }));
  const snack = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('documents'),
      {
        provide: AuthService,
        useValue: {
          activeFamily: () => ({ id: 'f1', name: 'Ивановы', role: 'member' }),
          permissions: () => o.permissions ?? MEMBER,
        },
      },
      { provide: MatDialog, useValue: { open: dialog } },
      { provide: MatSnackBar, useValue: { open: snack } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(PeoplePage);
  TestBed.tick();
  http.expectOne('/api/v1/people').flush({ people: o.people ?? PEOPLE });
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const rows = () => [...el.querySelectorAll<HTMLElement>('[data-test="person-row"]')];
  /** Lets promises run while a request is pending (whenStable would wait for it). */
  const tick = async () => {
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve));
  };
  return { el, rows, http, settle, tick, dialog, snack };
}

describe('PeoplePage', () => {
  it('lists people with how many documents name them', async () => {
    const { rows } = await render();
    expect(rows().map((r) => r.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      expect.stringContaining('Иван Петрович 3 documents'),
      expect.stringContaining('Мария No documents'),
    ]);
  });

  it('an empty list explains where people come from', async () => {
    const { el } = await render({ people: [] });
    expect(el.querySelector('[data-test="people-empty"]')?.textContent).toContain('document');
  });

  it('a member renames a person in place', async () => {
    const { rows, http, settle, tick } = await render();
    expect(rows()[0]!.querySelector('[data-test="person-delete"]')).toBeNull();
    rows()[0]!.querySelector<HTMLElement>('[data-test="person-rename"]')!.click();
    await settle();
    const input = rows()[0]!.querySelector<HTMLInputElement>('[data-test="person-name-input"]')!;
    input.value = ' Иван Петрович Сидоров ';
    input.dispatchEvent(new Event('input'));
    await settle();
    rows()[0]!.querySelector<HTMLElement>('[data-test="person-save"]')!.click();
    await tick();
    const req = http.expectOne({ method: 'PATCH', url: '/api/v1/people/p1' });
    expect(req.request.body).toEqual({ name: 'Иван Петрович Сидоров' });
    req.flush({ id: 'p1', name: 'Иван Петрович Сидоров', documentCount: 3 });
    await tick();
    http.expectOne('/api/v1/people').flush({
      people: [{ ...PEOPLE[0]!, name: 'Иван Петрович Сидоров' }, PEOPLE[1]!],
    });
    await settle();
    expect(rows()[0]!.textContent).toContain('Иван Петрович Сидоров');
  });

  it('an admin deletes a person after confirming, naming them and their documents', async () => {
    const { rows, http, settle, tick, dialog } = await render({ permissions: ADMIN });
    rows()[0]!.querySelector<HTMLElement>('[data-test="person-delete"]')!.click();
    await tick();
    expect(dialog).toHaveBeenCalledWith(ConfirmPersonDeleteDialog, {
      data: { name: 'Иван Петрович', count: 3 },
    });
    http.expectOne({ method: 'DELETE', url: '/api/v1/people/p1' }).flush(null);
    await tick();
    http.expectOne('/api/v1/people').flush({ people: [PEOPLE[1]!] });
    await settle();
    expect(rows().length).toBe(1);
  });

  it('a viewer only reads', async () => {
    const { rows } = await render({ permissions: ['asset:read'] });
    expect(rows()[0]!.querySelector('[data-test="person-rename"]')).toBeNull();
    expect(rows()[0]!.querySelector('[data-test="person-delete"]')).toBeNull();
  });

  it('has no literal text in its templates', () => {
    expect(literalText(`${FEATURE}/people.page.html`)).toBe('');
    expect(literalText(`${UI}/confirm-person-delete.dialog.html`)).toBe('');
  });
});
