import { BreakpointObserver } from '@angular/cdk/layout';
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
  it('shows the main action and Delete with their labels, the rest behind More', async () => {
    const el = await render(true);
    const hooks = [...el.querySelectorAll('button[data-test]')].map((b) =>
      b.getAttribute('data-test'),
    );
    expect(hooks).toEqual([
      'selection-clear',
      'selection-remove',
      'selection-delete',
      'selection-more',
    ]);
    expect(el.querySelector('[data-test="selection-remove"]')?.textContent?.trim()).toBe(
      'Убрать из альбома',
    );
    expect(el.querySelector('[data-test="selection-delete"]')?.textContent?.trim()).toBe('Удалить');
  });

  it('on a phone turns them into icons that still name themselves', async () => {
    const el = await render(false);
    for (const [hook, name] of [
      ['selection-remove', 'Убрать из альбома'],
      ['selection-delete', 'Удалить'],
    ] as const) {
      const button = el.querySelector(`[data-test="${hook}"]`) as HTMLElement;
      expect(button.textContent?.trim()).toBe('');
      expect(button.getAttribute('aria-label')).toBe(name);
      expect(button.classList).toContain('mat-mdc-tooltip-trigger');
    }
    expect(el.querySelector('[data-test="selection-more"]')).not.toBeNull();
  });
});
