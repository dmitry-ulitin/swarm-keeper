import { BreakpointObserver } from '@angular/cdk/layout';
import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { BehaviorSubject, map } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FILTER_SECTIONS } from '../data-access';
import { type Condition, FilterButton, FilterChips } from '../ui';
import { UI, fileLoader, literalText } from './testing';

/** Keeps the conditions, as the page does with its address. */
@Component({
  imports: [FilterButton, FilterChips],
  template: `
    <sk-filter-button
      [sections]="sections"
      [active]="active()"
      [people]="people"
      [tags]="tags"
      (opened)="openings = openings + 1"
      (changed)="change($event)"
      (cleared)="on.set({})"
    />
    <sk-filter-chips
      [active]="active()"
      [disabled]="disabled()"
      (removed)="remove($event)"
      (cleared)="on.set({})"
      (lastGone)="emptied = true"
    />
  `,
})
class Host {
  readonly sections = FILTER_SECTIONS;
  readonly people = { list: [], failed: false, max: 10 };
  readonly tags = { list: [], failed: false, max: 10 };
  openings = 0;
  readonly on = signal<Record<string, string>>({});
  readonly disabled = signal(false);
  emptied = false;
  readonly sent: { key: string; value: string | null }[] = [];
  /** People, who may be several. */
  readonly persons = signal<Condition[]>([]);
  readonly active = computed<Condition[]>(() => [
    ...Object.entries(this.on()).map(([key, value]) => ({ key, value })),
    ...this.persons(),
  ]);
  remove(condition: Condition) {
    if (condition.key !== 'person') this.change({ key: condition.key, value: null });
    this.persons.update((all) => all.filter((one) => one !== condition));
  }
  change(change: { key: string; value: string | null }) {
    this.sent.push(change);
    this.on.update((on) => {
      const next = { ...on };
      if (change.value === null) delete next[change.key];
      else next[change.key] = change.value;
      return next;
    });
  }
}

async function render(o: { lang?: 'en' | 'ru'; wide?: boolean; on?: Record<string, string> } = {}) {
  const wide = new BehaviorSubject(o.wide ?? true);
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      {
        provide: BreakpointObserver,
        useValue: {
          observe: () => wide.pipe(map((matches) => ({ matches, breakpoints: {} }))),
          // The bottom sheet asks for its own breakpoints.
          isMatched: () => false,
        },
      },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const fixture = TestBed.createComponent(Host);
  document.body.append(fixture.nativeElement);
  fixture.componentInstance.on.set(o.on ?? {});
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    }
  };
  await settle();
  const q = (hook: string) => document.querySelector<HTMLElement>(`[data-test="${hook}"]`);
  const click = async (hook: string) => {
    q(hook)!.focus();
    q(hook)!.click();
    await settle();
  };
  return { host: fixture.componentInstance, q, click, settle, wide };
}

const pressed = (el: HTMLElement | null) => el?.getAttribute('aria-pressed');

describe('FilterButton', () => {
  // Nothing is laid out here, and the CDK gives the focus only to what takes up room.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1);
  });
  afterEach(() => vi.restoreAllMocks());
  afterEach(() => TestBed.resetTestingModule());

  it('offers the sections given, each as a named group of buttons', async () => {
    const v = await render();
    expect(v.q('filter-panel')).toBeNull();
    await v.click('filter');
    const groups = [...v.q('filter-panel')!.querySelectorAll('[role="group"]')].map((group) => [
      document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent?.trim(),
      ...[...group.querySelectorAll('button')].map((button) => button.textContent?.trim()),
    ]);
    expect(groups).toEqual([
      ['Favorites', 'Favorites only'],
      ['Whose', 'Mine', 'Private'],
      ['Uploaded', 'Last 24 hours', 'Last week', 'Last month'],
      ['Type', 'Photos', 'Videos'],
    ]);
  });

  it('a choice is sent at once and the panel stays; the chosen one again takes it off', async () => {
    const v = await render();
    await v.click('filter');
    await v.click('filter-show-mine');
    expect(v.host.sent).toEqual([{ key: 'show', value: 'mine' }]);
    expect(pressed(v.q('filter-show-mine'))).toBe('true');
    await v.click('filter-show-private');
    expect(v.host.sent.at(-1)).toEqual({ key: 'show', value: 'private' });
    expect(pressed(v.q('filter-show-mine'))).toBe('false');
    await v.click('filter-show-private');
    expect(v.host.sent.at(-1)).toEqual({ key: 'show', value: null });
    expect(v.q('filter-panel')).not.toBeNull();
  });

  it('says each time it is opened, for the people to be read', async () => {
    const v = await render();
    expect(v.host.openings).toBe(0);
    await v.click('filter');
    await v.click('filter-done');
    await v.click('filter');
    expect(v.host.openings).toBe(2);
  });

  it('says how many conditions are on, and has no number without any', async () => {
    const v = await render({ on: { show: 'mine', kind: 'video' } });
    expect(v.q('filter')!.getAttribute('aria-label')).toBe('Filter, 2 conditions');
    expect(v.q('filter-count')!.textContent!.trim()).toBe('2');
    await v.click('filter');
    await v.click('filter-clear');
    expect(v.q('filter')!.getAttribute('aria-label')).toBe('Filter');
    expect(v.q('filter-count')).toBeNull();
    expect(v.q('filter-panel')).not.toBeNull();
  });

  it.each([true, false])(
    'takes the focus and gives it back when closed (wide: %s)',
    async (wide) => {
      const v = await render({ wide });
      const closings = [
        () => v.click('filter-done'),
        async () => {
          document.activeElement!.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }),
          );
          await v.settle();
        },
        async () => {
          document.querySelector<HTMLElement>('.cdk-overlay-backdrop')!.click();
          await v.settle();
        },
      ];
      for (const close of closings) {
        await v.click('filter');
        expect(v.q('filter')!.getAttribute('aria-expanded')).toBe('true');
        expect(
          document.querySelector('.cdk-overlay-container')!.contains(document.activeElement),
        ).toBe(true);
        await close();
        expect(v.q('filter-panel')).toBeNull();
        expect(document.activeElement).toBe(v.q('filter'));
        expect(v.q('filter')!.getAttribute('aria-expanded')).toBe('false');
      }
    },
  );

  it('on a phone the panel is a bottom sheet with live choices', async () => {
    const v = await render({ wide: false });
    await v.click('filter');
    expect(document.querySelector('mat-bottom-sheet-container')).not.toBeNull();
    await v.click('filter-kind-video');
    expect(pressed(v.q('filter-kind-video'))).toBe('true');
  });

  it('closes when the window crosses to a phone’s width or back', async () => {
    const v = await render({ wide: true });
    await v.click('filter');
    v.wide.next(false);
    await v.settle();
    expect(v.q('filter-panel')).toBeNull();
    await v.click('filter');
    expect(document.querySelector('mat-bottom-sheet-container')).not.toBeNull();
    v.wide.next(true);
    await v.settle();
    expect(v.q('filter-panel')).toBeNull();
  });

  it('has its texts in Russian, and no literal text', async () => {
    const v = await render({ lang: 'ru', on: { show: 'private', uploaded: 'week' } });
    expect(v.q('filter')!.getAttribute('aria-label')).toBe('Фильтр, 2 условия');
    await v.click('filter');
    expect(v.q('filter-panel')!.textContent).toContain('Личные');
    expect(v.q('filter-panel')!.textContent).toContain('За неделю');
    expect(v.q('filter-chip-uploaded')!.textContent).toContain('Загружены за неделю');
    for (const file of ['filter-button', 'filter-panel', 'filter-chips']) {
      expect(literalText(`${UI}/${file}.html`)).toBe('');
    }
  });
});

describe('FilterChips', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('each condition says what pressing it removes; Clear removes all', async () => {
    const v = await render({ on: { show: 'mine', uploaded: 'day', kind: 'photo' } });
    const chip = v.q('filter-chip-uploaded')!;
    expect(chip.textContent).toContain('Uploaded in the last 24 hours');
    expect(chip.getAttribute('aria-label')).toBe('Remove: Uploaded in the last 24 hours');
    await v.click('filter-chip-uploaded');
    expect(v.host.on()).toEqual({ show: 'mine', kind: 'photo' });
    await v.click('filter-chips-clear');
    expect(v.host.on()).toEqual({});
    expect(document.querySelector('[data-test^="filter-chip"]')).toBeNull();
  });

  it('keeps the keyboard’s place: the next condition, then the previous, then says it has none', async () => {
    const v = await render({ on: { show: 'mine', uploaded: 'day', kind: 'photo' } });
    const focused = () => (document.activeElement as HTMLElement).dataset['test'];
    await v.click('filter-chip-uploaded');
    expect(focused()).toBe('filter-chip-kind');
    await v.click('filter-chip-kind');
    expect(focused()).toBe('filter-chip-show');
    expect(v.host.emptied).toBe(false);
    await v.click('filter-chip-show');
    expect(v.host.emptied).toBe(true);
  });

  it('a place has a chip with its name, and so has none', async () => {
    const v = await render({ lang: 'ru' });
    const chip = async (condition: Omit<Condition, 'key'>) => {
      v.host.persons.set([{ key: 'place', ...condition }]);
      await v.settle();
      return v.q('filter-chip-place')!;
    };
    const named = await chip({ value: '3.1.2', label: 'Варенна' });
    expect(named.textContent).toContain('Место: Варенна');
    expect(named.getAttribute('aria-label')).toBe('Убрать: Место: Варенна');
    const several = await chip({ value: '3.1.2', called: 'gallery.map.several' });
    expect(several.textContent).toContain('Место: Несколько мест');
    expect((await chip({ value: '3.1.2' })).textContent).not.toContain(':');
    expect((await chip({ value: 'none' })).textContent).toContain('Без места');
  });

  it('people have a chip each, by name, and each goes by itself', async () => {
    const v = await render({ lang: 'ru', on: { kind: 'photo' } });
    v.host.persons.set([
      { key: 'person', value: 'valya', label: 'Бабушка Валя' },
      { key: 'person', value: 'gone', unknown: true },
      { key: 'person', value: 'loading' },
    ]);
    await v.settle();
    const chips = () => [
      ...document.querySelectorAll<HTMLElement>('[data-test="filter-chip-person"]'),
    ];
    expect(chips().map((chip) => chip.getAttribute('aria-label'))).toEqual([
      'Убрать: Бабушка Валя',
      'Убрать: Неизвестный человек',
      'Убрать: Человек',
    ]);
    expect(chips()[0]!.textContent).toContain('Бабушка Валя');
    expect(v.q('filter-count')!.textContent!.trim()).toBe('4');
    chips()[1]!.focus();
    chips()[1]!.click();
    await v.settle();
    expect(v.host.persons().map(({ value }) => value)).toEqual(['valya', 'loading']);
    expect(document.activeElement).toBe(chips()[1]);
  });

  it('disabled conditions stay readable and cannot be pressed', async () => {
    const v = await render({ on: { show: 'mine' } });
    v.host.disabled.set(true);
    await v.settle();
    expect(v.q('filter-chip-show')!.textContent).toContain('Mine');
    await v.click('filter-chip-show');
    await v.click('filter-chips-clear');
    expect(v.host.on()).toEqual({ show: 'mine' });
  });
});
