import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it } from 'vitest';
import { type FilterPerson, FilterPanel, type PeopleChoice } from '../ui';
import { UI, fileLoader, literalText } from './testing';

const who = (id: string, name: string, photoCount: number, faceId: string | null = null) => ({
  ...{ id, name, photoCount, faceId, faceVersion: faceId ? 2 : 0 },
});
const FAMILY = [
  who('anya', 'Аня', 3),
  who('valya', 'Бабушка Валя', 40, 'face-v'),
  who('ivan', 'Иван Петров', 5),
  who('nobody', 'Никто', 0),
  who('petr', 'Пётр', 1),
];
/** `count` people, the last with the most photos. */
const crowd = (count: number) =>
  Array.from({ length: count }, (_, n) => who(`p${n}`, `Person ${n}`, n + 1));

/** Keeps the choice, as the page does with its address. */
@Component({
  imports: [FilterPanel],
  template: `
    <sk-filter-panel
      [sections]="[]"
      [active]="active()"
      [people]="people()"
      (personToggled)="toggle($event)"
      (peopleRetried)="retries = retries + 1"
      (cleared)="chosen.set([])"
    />
  `,
})
class Host {
  readonly list = signal<readonly FilterPerson[] | null>(FAMILY);
  readonly failed = signal(false);
  readonly people = computed<PeopleChoice>(() => ({
    ...{ list: this.list(), failed: this.failed(), max: 10 },
  }));
  readonly chosen = signal<string[]>([]);
  readonly active = computed(() => this.chosen().map((value) => ({ key: 'person', value })));
  retries = 0;
  toggle(id: string) {
    this.chosen.update((all) =>
      all.includes(id) ? all.filter((one) => one !== id) : [...all, id],
    );
  }
}

interface Options {
  list?: readonly FilterPerson[] | null;
  chosen?: string[];
  failed?: boolean;
  lang?: 'en' | 'ru';
}

async function render(o: Options = {}) {
  TestBed.configureTestingModule({
    providers: [provideWebCore(), provideIcons(), fileLoader, provideTranslocoScope('gallery')],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const fixture = TestBed.createComponent(Host);
  const host = fixture.componentInstance;
  if (o.list !== undefined) host.list.set(o.list);
  host.chosen.set(o.chosen ?? []);
  host.failed.set(o.failed ?? false);
  const el = fixture.nativeElement as HTMLElement;
  document.body.append(el);
  const settle = async () => {
    for (let i = 0; i < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    }
  };
  await settle();
  const q = (hook: string) => el.querySelector<HTMLElement>(`[data-test="${hook}"]`);
  const rows = () => [...el.querySelectorAll<HTMLElement>('[data-test^="filter-person-row"]')];
  const box = (name: string) =>
    rows()
      .find((row) => nameOf(row) === name)
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? null;
  const nameOf = (row: Element) => row.querySelector('.name')!.textContent!.trim();
  const names = () => rows().map(nameOf);
  const ticked = () => names().filter((name) => box(name)!.checked);
  const press = async (node: HTMLElement | null) => {
    node!.focus();
    node!.click();
    await settle();
  };
  const search = async (text: string) => {
    const field = q('filter-person-search') as HTMLInputElement;
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  return { host, el, q, rows, box, names, ticked, press, search, settle };
}

describe('the filter by people', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('offers people with photos, those with most first, by face and name', async () => {
    const v = await render({ lang: 'ru' });
    expect(v.names()).toEqual(['Бабушка Валя', 'Иван Петров', 'Аня', 'Пётр']);
    const faces = v.rows().map((row) => row.querySelector('sk-person-avatar img'));
    expect(faces.map((img) => img?.getAttribute('src') ?? null)).toEqual([
      '/api/v1/faces/face-v/picture?v=2',
      ...[null, null, null],
    ]);
    const group = v.q('filter-people')!;
    expect(group.getAttribute('role')).toBe('group');
    expect(document.getElementById(group.getAttribute('aria-labelledby')!)!.textContent).toContain(
      'Люди',
    );
    expect(v.q('filter-person-search')!.getAttribute('aria-label')).toBe('Найти человека');
  });

  it('several are ticked, and it says they are looked for all together', async () => {
    const v = await render();
    await v.press(v.box('Аня'));
    await v.press(v.box('Пётр'));
    expect(v.host.chosen()).toEqual(['anya', 'petr']);
    expect(v.ticked()).toEqual(['Аня', 'Пётр']);
    // Nothing moves under the hand.
    expect(v.names()).toEqual(['Бабушка Валя', 'Иван Петров', 'Аня', 'Пётр']);
    expect(v.q('filter-people-note')!.textContent!.trim()).toBe(
      'Pick several for photos of them all together',
    );
    await v.press(v.box('Аня'));
    expect(v.host.chosen()).toEqual(['petr']);
  });

  it('one person alone needs no such words', async () => {
    const v = await render({ list: [FAMILY[1]!] });
    expect(v.names()).toEqual(['Бабушка Валя']);
    expect(v.q('filter-people-note')!.textContent!.trim()).toBe('');
  });

  it('shows eight until searched; "петр" finds "Пётр", names that begin so first', async () => {
    const v = await render({ list: [...crowd(12), ...FAMILY] });
    expect(v.names()).toHaveLength(8);
    expect(v.names().slice(0, 2)).toEqual(['Бабушка Валя', 'Person 11']);
    await v.search('петр');
    expect(v.names()).toEqual(['Пётр', 'Иван Петров']);
    await v.search('person');
    expect(v.names()).toHaveLength(12);
    await v.search('никто');
    expect(v.names()).toEqual([]);
    expect(v.q('filter-people-nobody')!.textContent!.trim()).toBe('Nobody found');
    expect(v.q('filter-people-nobody')!.closest('[role="status"]')).not.toBeNull();
    await v.search('');
    expect(v.names()).toHaveLength(8);
    expect(v.q('filter-people-nobody')).toBeNull();
  });

  it('the chosen always show: past the eighth, not found, without photos, unknown', async () => {
    const v = await render({
      list: [...crowd(12), ...FAMILY],
      chosen: ['p0', 'nobody', 'gone'],
    });
    const chosen = ['Person 0', 'Никто', 'Unknown person'];
    expect(v.names()).toHaveLength(11);
    expect(v.names().slice(0, 4)).toEqual([...chosen, 'Бабушка Валя']);
    expect(v.ticked()).toEqual(chosen);
    await v.search('аня');
    expect(v.names()).toEqual(['Аня', ...chosen]);
    await v.press(v.box('Unknown person'));
    expect(v.host.chosen()).toEqual(['p0', 'nobody']);
  });

  it('opens with the chosen first, and ticking moves nobody until it opens again', async () => {
    const v = await render({ list: crowd(12), chosen: ['p1', 'p9'] });
    const others = [11, 10, 8, 7, 6, 5, 4, 3].map((n) => `Person ${n}`);
    const opened = ['Person 1', 'Person 9', ...others];
    expect(v.names()).toEqual(opened);
    await v.press(v.box('Person 1'));
    await v.press(v.box('Person 4'));
    expect(v.names()).toEqual(opened);
    // Nor does a search in between.
    await v.search('person 2');
    await v.press(v.box('Person 2'));
    await v.search('');
    expect(v.names()).toEqual([...opened, 'Person 2']);
    expect(v.ticked()).toEqual(['Person 9', 'Person 4', 'Person 2']);
  });

  it('a fresh list moves and takes away nobody; newcomers come last', async () => {
    const v = await render({ chosen: ['anya'] });
    const opened = ['Аня', 'Бабушка Валя', 'Иван Петров', 'Пётр'];
    expect(v.names()).toEqual(opened);
    const box = v.box('Пётр');
    // Valya has no photos any more, Ivan is gone, Pyotr has the most.
    v.host.list.set([
      who('new', 'Новый', 50),
      who('petr', 'Пётр', 60),
      who('anya', 'Аня', 3),
      who('valya', 'Бабушка Валя', 0),
    ]);
    await v.settle();
    expect(v.names()).toEqual([...opened, 'Новый']);
    expect(v.box('Пётр')).toBe(box);
  });

  it('nor does it under a search', async () => {
    const v = await render();
    await v.search('петр');
    expect(v.names()).toEqual(['Пётр', 'Иван Петров']);
    v.host.list.set([who('petrova', 'Петрова', 9), ...FAMILY]);
    await v.settle();
    expect(v.names()).toEqual(['Пётр', 'Иван Петров', 'Петрова']);
  });

  it('the group stays when a fresh list has nobody with photos', async () => {
    const v = await render();
    v.host.list.set([FAMILY[3]!]);
    await v.settle();
    expect(v.names()).toHaveLength(4);
  });

  it('one just unticked stays in its place, with the focus, until the next search', async () => {
    const v = await render({ list: crowd(12), chosen: ['p0'] });
    const box = v.box('Person 0')!;
    await v.press(box);
    expect(v.host.chosen()).toEqual([]);
    expect(v.box('Person 0')).toBe(box);
    expect(document.activeElement).toBe(box);
    await v.press(v.q('filter-clear'));
    await v.search('person 1');
    expect(v.names()).toEqual(['Person 11', 'Person 10', 'Person 1']);
  });

  it('with ten chosen nobody else can be picked, and it says so', async () => {
    const list = crowd(11);
    const v = await render({ list, chosen: list.slice(1, 10).map(({ id }) => id) });
    expect(v.box('Person 10')!.disabled).toBe(false);
    await v.press(v.box('Person 10'));
    expect(v.host.chosen()).toHaveLength(10);
    await v.search('person');
    expect(v.box('Person 0')!.disabled).toBe(true);
    expect(v.box('Person 5')!.disabled).toBe(false);
    const note = v.q('filter-people-note')!;
    expect(note.textContent!.trim()).toBe('No more than 10 people');
    expect(note.getAttribute('role')).toBe('status');
    await v.press(v.box('Person 5'));
    expect(v.box('Person 0')!.disabled).toBe(false);
  });

  it('is not there while nobody has photos, nor before the people are known', async () => {
    const v = await render({ list: [FAMILY[3]!] });
    expect(v.q('filter-people')).toBeNull();
    v.host.list.set(null);
    await v.settle();
    expect(v.q('filter-people')).toBeNull();
    v.host.list.set(FAMILY);
    await v.settle();
    expect(v.q('filter-people')).not.toBeNull();
  });

  it('while the people load, one chosen is not called unknown', async () => {
    const v = await render({ list: null, chosen: ['valya'] });
    expect(v.names()).toEqual(['Person']);
    v.host.list.set(FAMILY);
    await v.settle();
    expect(v.ticked()).toEqual(['Бабушка Валя']);
  });

  it('people that did not load can be asked for again, and the chosen taken off', async () => {
    const v = await render({ list: null, failed: true, chosen: ['valya'] });
    expect(v.q('filter-people-failed')!.getAttribute('role')).toBe('alert');
    await v.press(v.q('filter-people-retry'));
    expect(v.host.retries).toBe(1);
    await v.press(v.box('Person'));
    expect(v.host.chosen()).toEqual([]);
  });

  describe('the focus, when what had it is gone', () => {
    it('Try again that worked hands it to the search', async () => {
      const v = await render({ list: null, failed: true, chosen: ['valya'] });
      await v.press(v.q('filter-people-retry'));
      v.host.list.set(FAMILY);
      v.host.failed.set(false);
      await v.settle();
      expect(document.activeElement).toBe(v.q('filter-person-search'));
    });

    it('Try again that found nobody with photos hands it to Done', async () => {
      const v = await render({ list: null, failed: true });
      await v.press(v.q('filter-people-retry'));
      v.host.list.set([FAMILY[3]!]);
      v.host.failed.set(false);
      await v.settle();
      expect(v.q('filter-people')).toBeNull();
      expect(document.activeElement).toBe(v.q('filter-done'));
    });

    it('the last one unticked, with nobody else to pick, hands it to Done', async () => {
      const v = await render({ list: [FAMILY[3]!], chosen: ['nobody'] });
      await v.press(v.box('Никто'));
      expect(v.q('filter-people')).toBeNull();
      expect(document.activeElement).toBe(v.q('filter-done'));
    });

    it('it stays where it has gone meanwhile', async () => {
      const v = await render({ list: null, failed: true, chosen: ['valya'] });
      await v.press(v.q('filter-people-retry'));
      v.q('filter-done')!.focus();
      v.host.list.set(FAMILY);
      v.host.failed.set(false);
      await v.settle();
      expect(document.activeElement).toBe(v.q('filter-done'));
    });
  });

  it('has no literal text', () => {
    expect(literalText(`${UI}/people-filter.html`)).toBe('');
  });
});
