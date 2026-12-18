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

async function render(wide: boolean, inputs: Record<string, boolean> = {}) {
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
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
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

  it('offers Make a document above the divider only when every selected item may become one', async () => {
    const without = await render(true);
    (without.querySelector('[data-test="selection-more"]') as HTMLElement).click();
    await TestBed.inject(ApplicationRef).whenStable();
    expect(document.querySelector('[data-test="selection-make-document"]')).toBeNull();
    document.querySelector('.cdk-overlay-backdrop')?.dispatchEvent(new MouseEvent('click'));
    TestBed.resetTestingModule();

    const el = await render(true, { canMakeDocument: true });
    const fixture = TestBed.inject(ApplicationRef);
    (el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
    await fixture.whenStable();
    const items = [...document.querySelectorAll('.mat-mdc-menu-panel [data-test]')].map((i) =>
      i.getAttribute('data-test'),
    );
    expect(items).toEqual(['selection-share', 'selection-make-document', 'selection-delete']);
    expect(
      document.querySelector('[data-test="selection-make-document"]')?.textContent?.trim(),
    ).toBe('Сделать документом');
  });

  it('opens More for Make a document alone', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideWebCore(),
        provideIcons(),
        fileLoader,
        provideTranslocoScope('gallery'),
        {
          provide: BreakpointObserver,
          useValue: { observe: () => of({ matches: true, breakpoints: {} }) },
        },
      ],
    });
    const fixture = TestBed.createComponent(SelectionBar);
    fixture.componentRef.setInput('count', 1);
    fixture.componentRef.setInput('canMakeDocument', true);
    let made = 0;
    fixture.componentInstance.makeDocument.subscribe(() => made++);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    (el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
    await fixture.whenStable();
    (document.querySelector('[data-test="selection-make-document"]') as HTMLElement).click();
    expect(made).toBe(1);
  });
});
