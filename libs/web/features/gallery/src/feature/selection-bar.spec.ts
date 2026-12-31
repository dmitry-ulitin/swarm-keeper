import { BreakpointObserver } from '@angular/cdk/layout';
import { ApplicationRef } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { SelectionBar } from '../ui';
import { fileLoader } from './testing';

let lastBar: ComponentFixture<SelectionBar> | null = null;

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
  lastBar = fixture;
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

  it('offers Tags in More, after the favorites, to whoever may change them', async () => {
    const el = await render(true, { canTag: true, canFavorite: true, canDelete: false });
    let pressed = 0;
    (el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
    await TestBed.inject(ApplicationRef).whenStable();
    const items = [...document.querySelectorAll<HTMLElement>('.mat-mdc-menu-panel [data-test]')];
    expect(items.map((i) => i.dataset['test'])).toEqual([
      'selection-favorite',
      'selection-tags',
      'selection-share',
    ]);
    expect(items[1]!.textContent.trim()).toBe('Теги');
    lastBar!.componentInstance.tag.subscribe(() => pressed++);
    items[1]!.click();
    expect(pressed).toBe(1);
  });

  it('offers Place beside Tags', async () => {
    const el = await render(true, { canTag: true, canPlace: true, canDelete: false });
    let pressed = 0;
    (el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
    await TestBed.inject(ApplicationRef).whenStable();
    const items = [...document.querySelectorAll<HTMLElement>('.mat-mdc-menu-panel [data-test]')];
    expect(items.map((i) => i.dataset['test'])).toEqual([
      'selection-tags',
      'selection-place',
      'selection-share',
    ]);
    expect(items[1]!.textContent.trim()).toBe('Место');
    lastBar!.componentInstance.place.subscribe(() => pressed++);
    items[1]!.click();
    expect(pressed).toBe(1);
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

  it('offers Join into a document after Make a document', async () => {
    const el = await render(true, { canMakeDocument: true, canJoin: true });
    (el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
    await TestBed.inject(ApplicationRef).whenStable();
    const items = [...document.querySelectorAll('.mat-mdc-menu-panel [data-test]')].map((i) =>
      i.getAttribute('data-test'),
    );
    expect(items).toEqual([
      ...['selection-share', 'selection-make-document', 'selection-join', 'selection-delete'],
    ]);
    expect(document.querySelector('[data-test="selection-join"]')?.textContent?.trim()).toBe(
      'Объединить в документ',
    );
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

  it('while gathering shows the progress and Cancel in place of every action', async () => {
    const el = await render(true, { gathering: true, canDownload: true, canAddToAlbum: true });
    const hooks = [...el.querySelectorAll('button[data-test]')].map((b) =>
      b.getAttribute('data-test'),
    );
    expect(hooks).toEqual(['selection-stop']);
    expect(el.querySelector('[data-test="selection-count"]')?.textContent?.trim()).toBe(
      'Выбрано: 2',
    );
    expect(el.querySelector('[data-test="selection-gathering"]')?.textContent?.trim()).toBe(
      'Добавляем остальные…',
    );
  });

  it('on a phone gathering keeps to one line: Cancel is an icon and the count gives way', async () => {
    const el = await render(false, { gathering: true });
    const stop = el.querySelector<HTMLElement>('[data-test="selection-stop"]')!;
    expect(stop.textContent?.trim()).toBe('');
    expect(stop.getAttribute('aria-label')).toBe('Отменить');
    expect(el.querySelector('[data-test="selection-count"]')).toBeNull();
    expect(el.querySelector('[data-test="selection-gathering"]')).not.toBeNull();
  });

  it('with nothing selected yet, gathering shows no count', async () => {
    TestBed.configureTestingModule({
      providers: [provideWebCore(), provideIcons(), fileLoader, provideTranslocoScope('gallery')],
    });
    const fixture = TestBed.createComponent(SelectionBar);
    fixture.componentRef.setInput('count', 0);
    fixture.componentRef.setInput('gathering', true);
    let stopped = 0;
    fixture.componentInstance.stop.subscribe(() => stopped++);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-test="selection-count"]')).toBeNull();
    el.querySelector<HTMLElement>('[data-test="selection-stop"]')!.click();
    expect(stopped).toBe(1);
  });

  it('offers Select all first in More, only with canSelectAll', async () => {
    const el = await render(true, { canSelectAll: true });
    (el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
    await TestBed.inject(ApplicationRef).whenStable();
    const items = [...document.querySelectorAll('.mat-mdc-menu-panel [data-test]')].map((i) =>
      i.getAttribute('data-test'),
    );
    expect(items).toEqual(['selection-all', 'selection-share', 'selection-delete']);
  });

  /** The bar with these inputs only, its More menu open. */
  async function more(inputs: Record<string, boolean>) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideWebCore(), provideIcons(), fileLoader, provideTranslocoScope('gallery')],
    });
    const fixture = TestBed.createComponent(SelectionBar);
    fixture.componentRef.setInput('count', 1);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    const set: boolean[] = [];
    fixture.componentInstance.favorite.subscribe((value) => set.push(value));
    await fixture.whenStable();
    fixture.nativeElement.querySelector('[data-test="selection-more"]')?.click();
    await fixture.whenStable();
    const items = [...document.querySelectorAll('.mat-mdc-menu-panel [data-test]')];
    return { items: items as HTMLElement[], set };
  }

  it.each([
    [false, 'Add to favorites', true],
    [true, 'Remove from favorites', false],
  ])('More offers favorites, all being favorites: %s', async (allFavorite, label, to) => {
    const { items, set } = await more({ canFavorite: true, allFavorite, canShare: true });
    expect(items.map((item) => item.getAttribute('data-test'))).toEqual([
      'selection-favorite',
      'selection-share',
    ]);
    expect(items[0]!.textContent?.trim()).toBe(label);
    items[0]!.click();
    expect(set).toEqual([to]);
  });

  it('More is there when favorites are all it has, set apart from Delete', async () => {
    expect((await more({ canFavorite: true })).items).toHaveLength(1);
    expect(document.querySelector('.mat-mdc-menu-panel mat-divider')).toBeNull();
    expect((await more({ canFavorite: true, canDelete: true })).items).toHaveLength(2);
    expect(document.querySelector('.mat-mdc-menu-panel mat-divider')).not.toBeNull();
  });
});
