import { BreakpointObserver } from '@angular/cdk/layout';
import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { SelectionBar } from '../ui';
import { fileLoader } from './testing';

async function render(wide: boolean) {
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      {
        provide: BreakpointObserver,
        useValue: { observe: () => of({ matches: wide, breakpoints: {} }) },
      },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const fixture = TestBed.createComponent(SelectionBar);
  fixture.componentRef.setInput('count', 2);
  fixture.componentRef.setInput('canRemove', true);
  fixture.componentRef.setInput('canDelete', true);
  fixture.componentRef.setInput('canShare', true);
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

describe('SelectionBar', () => {
  it('shows only the main action with its label; Delete and the rest are behind More', async () => {
    const el = await render(true);
    const hooks = [...el.querySelectorAll('button[data-test]')].map((b) =>
      b.getAttribute('data-test'),
    );
    expect(hooks).toEqual(['selection-clear', 'selection-remove', 'selection-more']);
    expect(el.querySelector('[data-test="selection-remove"]')?.textContent?.trim()).toBe(
      'Убрать из альбома',
    );
  });

  it('on a phone turns the main action into an icon that still names itself', async () => {
    const el = await render(false);
    for (const [hook, name] of [['selection-remove', 'Убрать из альбома']] as const) {
      const button = el.querySelector(`[data-test="${hook}"]`) as HTMLElement;
      expect(button.textContent?.trim()).toBe('');
      expect(button.getAttribute('aria-label')).toBe(name);
      expect(button.classList).toContain('mat-mdc-tooltip-trigger');
    }
    expect(el.querySelector('[data-test="selection-more"]')).not.toBeNull();
  });

  it('keeps Delete last in the More menu, apart from the rest', async () => {
    const el = await render(true);
    (el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
    await TestBed.inject(ApplicationRef).whenStable();
    const items = [...document.querySelectorAll('.mat-mdc-menu-panel [data-test]')].map((i) =>
      i.getAttribute('data-test'),
    );
    expect(items).toEqual(['selection-share', 'selection-delete']);
    expect(document.querySelector('.mat-mdc-menu-panel mat-divider')).not.toBeNull();
    expect(document.querySelector('[data-test="selection-delete"]')?.textContent?.trim()).toBe(
      'Удалить',
    );
  });
});
