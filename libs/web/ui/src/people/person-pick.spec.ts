import { readFileSync } from 'node:fs';
import { Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  TRANSLOCO_LOADER,
  type Translation,
  type TranslocoLoader,
  TranslocoService,
  provideTransloco,
} from '@jsverse/transloco';
import { afterEach, describe, expect, it } from 'vitest';
import { provideIcons } from '../icons';
import { PersonPick, type PickPerson, type PickedPerson } from './person-pick';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
};
class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return Promise.resolve(files[path] ?? {});
  }
}

const PEOPLE: PickPerson[] = [
  { id: 'p1', name: 'Бабушка Валя', faceId: 'f1', faceVersion: 2 },
  { id: 'p2', name: 'Пётр', faceId: null, faceVersion: 0 },
  { id: 'p3', name: 'Иван Петров', faceId: null, faceVersion: 0 },
];

@Component({
  imports: [PersonPick],
  template: `<sk-person-pick
    label="Кто это?"
    [people]="people()"
    [busy]="busy()"
    [text]="text()"
    [placeholder]="placeholder()"
    (picked)="picked.push($event)"
  />`,
})
class Host {
  readonly people = signal(PEOPLE);
  readonly busy = signal(false);
  readonly text = signal('');
  readonly placeholder = signal<string | undefined>(undefined);
  readonly picked: PickedPerson[] = [];
  readonly pick = viewChild.required(PersonPick);
}

async function render(people = PEOPLE) {
  TestBed.configureTestingModule({
    providers: [
      provideIcons(),
      provideTransloco({
        config: {
          availableLangs: ['en', 'ru'],
          defaultLang: 'ru',
          // The app reads the texts as ICU messages; a name in them is all there is here.
          interpolation: ['{', '}'],
        },
      }),
      { provide: TRANSLOCO_LOADER, useClass: FileLoader },
    ],
  });
  TestBed.inject(TranslocoService).setActiveLang('ru');
  const fixture = TestBed.createComponent(Host);
  const host = fixture.componentInstance;
  host.people.set(people);
  document.body.append(fixture.nativeElement);
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  await settle();
  const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
    '[data-test="pick-input"]',
  )!;
  const type = async (text: string) => {
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const press = async (key: 'Enter' | 'ArrowDown', init: KeyboardEventInit = {}) => {
    const keyCode = { Enter: 13, ArrowDown: 40 }[key];
    const event = new KeyboardEvent('keydown', {
      key,
      keyCode,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    input.dispatchEvent(event);
    await settle();
    return event;
  };
  const options = () => [...document.querySelectorAll<HTMLElement>('[data-test="pick-option"]')];
  const names = () => options().map((o) => o.querySelector('.name')?.textContent?.trim());
  const add = () => document.querySelector<HTMLElement>('[data-test="pick-add"]');
  return { fixture, host, input, settle, type, press, options, names, add };
}

describe('PersonPick', () => {
  afterEach(() => document.querySelectorAll('.cdk-overlay-container').forEach((o) => o.remove()));

  it('is a combobox named by its label', async () => {
    const { input } = await render();
    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('aria-label')).toBe('Кто это?');
    expect(input.placeholder).toBe('Кто это?');
    expect(input.maxLength).toBe(200);
  });

  it('suggests those whose name has the text, in any case, ё like е', async () => {
    const { type, names, options, add } = await render();
    await type('');
    expect(names()).toEqual(['Бабушка Валя', 'Пётр', 'Иван Петров']);
    expect(add()).toBeNull();
    await type(' ВАЛ ');
    expect(names()).toEqual(['Бабушка Валя']);
    expect(options()[0]!.querySelector('img')?.getAttribute('src')).toBe(
      '/api/v1/faces/f1/picture?v=2',
    );
    await type('петр');
    expect(names()).toEqual(['Пётр', 'Иван Петров']);
    await type('Пётр');
    expect(names()).toEqual(['Пётр', 'Иван Петров']);
  });

  it('puts names that begin with the text first', async () => {
    const { type, names } = await render([
      { id: 'a', name: 'Татьяна', faceId: null, faceVersion: 0 },
      { id: 'b', name: 'Ян', faceId: null, faceVersion: 0 },
    ]);
    await type('ян');
    expect(names()).toEqual(['Ян', 'Татьяна']);
  });

  it('Enter with the name of somebody, in any case, picks them', async () => {
    const { host, type, press, add } = await render();
    await type(' бабушка валя ');
    expect(add()).toBeNull();
    const event = await press('Enter');
    expect(host.picked).toEqual([{ personId: 'p1' }]);
    expect(event.defaultPrevented).toBe(true);
    expect(document.querySelector('[data-test="pick-option"]')).toBeNull();
  });

  it('Enter with е for ё picks them too, but the list still lets one add the other name', async () => {
    const { host, type, press, add } = await render();
    await type('Петр');
    expect(add()?.textContent).toContain('Петр');
    await press('Enter');
    expect(host.picked).toEqual([{ personId: 'p2' }]);
  });

  it('Enter with a new name adds it, trimmed', async () => {
    const { host, type, press } = await render();
    await type('  Тётя Оля ');
    await press('Enter');
    expect(host.picked).toEqual([{ name: 'Тётя Оля' }]);
  });

  it('the last option adds a new name', async () => {
    const { host, type, add, settle } = await render();
    await type(' Вал ');
    const all = document.querySelectorAll('mat-option');
    expect(all[all.length - 1]).toBe(add());
    expect(add()?.textContent?.trim()).toBe('Добавить «Вал»');
    add()!.click();
    await settle();
    expect(host.picked).toEqual([{ name: 'Вал' }]);
  });

  it('a suggestion is picked by a press, or by arrows and Enter, once', async () => {
    const { host, input, type, press, options, settle } = await render();
    await type('в');
    options()[0]!.click();
    await settle();
    expect(host.picked).toEqual([{ personId: 'p1' }]);
    expect(input.value).toBe('Бабушка Валя');
    await type('пет');
    await press('ArrowDown');
    await press('Enter');
    expect(host.picked).toEqual([{ personId: 'p1' }, { personId: 'p2' }]);
  });

  it('nothing typed picks nobody', async () => {
    const { host, type, press } = await render();
    await press('Enter');
    await type('   ');
    await press('Enter');
    expect(host.picked).toEqual([]);
  });

  it('two people of one name both show, and Enter does not choose between them', async () => {
    const { host, input, type, press, names, options, settle } = await render([
      { id: 'a', name: 'Иван', faceId: null, faceVersion: 0 },
      { id: 'b', name: 'Иван', faceId: null, faceVersion: 0 },
    ]);
    await type('иван');
    expect(names()).toEqual(['Иван', 'Иван']);
    await press('Enter');
    expect(host.picked).toEqual([]);
    input.blur();
    host.pick().submit();
    await settle();
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    options()[1]!.click();
    await settle();
    expect(host.picked).toEqual([{ personId: 'b' }]);
  });

  it('picks nothing while busy, nor on a key held down', async () => {
    const { host, input, type, press, options, settle } = await render();
    await type('Оля');
    await press('Enter', { repeat: true });
    expect(host.picked).toEqual([]);
    await press('Enter');
    host.busy.set(true);
    await settle();
    await press('Enter');
    host.pick().submit();
    expect(host.picked).toEqual([{ name: 'Оля' }]);
    // The keyboard stays where it is, and the text for another try.
    expect(document.activeElement).toBe(input);
    expect(input.readOnly).toBe(true);
    expect(input.value).toBe('Оля');
    host.busy.set(false);
    await settle();
    await type('в');
    const option = options()[0]!;
    host.busy.set(true);
    await settle();
    option.click();
    await settle();
    expect(host.picked).toEqual([{ name: 'Оля' }]);
  });

  it('the page can focus it and submit it with a button of its own', async () => {
    const { host, input, type } = await render();
    host.pick().focus();
    expect(document.activeElement).toBe(input);
    await type('Оля');
    host.pick().submit();
    expect(host.picked).toEqual([{ name: 'Оля' }]);
  });

  it('focused by the page, shows the list only when it is asked for', async () => {
    const { host, input, press, names, type, settle } = await render();
    const open = () => input.getAttribute('aria-expanded');
    host.pick().focus();
    await settle();
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('role')).toBe('combobox');
    expect(open()).toBe('false');
    await press('ArrowDown');
    expect(open()).toBe('true');
    expect(names()).toHaveLength(3);
    /** Closed again, with the focus gone. */
    const leave = async () => {
      input.blur();
      document.body.click();
      await settle();
      expect(open()).toBe('false');
    };
    await leave();
    host.pick().focus();
    input.click();
    await settle();
    expect(open()).toBe('true');
    await leave();
    host.pick().focus();
    await type('в');
    expect(open()).toBe('true');
    await leave();
    // Somebody came by themselves.
    input.focus();
    await settle();
    expect(open()).toBe('true');
  });

  it('may show something else than its label while empty', async () => {
    const { host, input, settle } = await render();
    host.placeholder.set('Имя');
    await settle();
    expect(input.placeholder).toBe('Имя');
    expect(input.getAttribute('aria-label')).toBe('Кто это?');
  });

  it('can begin with a name, to be corrected', async () => {
    const { host, input, settle, type } = await render();
    host.text.set('Тётя Оль');
    await settle();
    expect(input.value).toBe('Тётя Оль');
    host.pick().submit();
    await type('Тётя Оля');
    host.pick().submit();
    expect(host.picked).toEqual([{ name: 'Тётя Оль' }, { name: 'Тётя Оля' }]);
  });

  it('has no literal text in its template', () => {
    const left = readFileSync('../../libs/web/ui/src/people/person-pick.html', 'utf8')
      .replace(/\{\{[\s\S]*?\}\}/g, '')
      .replace(/<[^>]*>/g, '')
      .replace(/@(?:else\s+if|[a-z]+)\s*(\((?:[^()]|\([^()]*\))*\))?\s*\{/gi, '')
      .replace(/[{}]/g, '')
      .trim();
    expect(left).toBe('');
  });
});
