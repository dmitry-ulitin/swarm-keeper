import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons, sameTag } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it } from 'vitest';
import { FilterPanel, type TagsChoice } from '../ui';
import { UI, fileLoader, literalText } from './testing';

const tag = (name: string, photos: number) => ({ name, photos });
const TAGS = [tag('Дача', 40), tag('Лето', 12), tag('Паспорт', 0), tag('Удача', 1)];
/** `count` tags, most used first. */
const crowd = (count: number) =>
  Array.from({ length: count }, (_, n) => tag(`Tag ${n}`, count - n));

/** Keeps the choice, as the page does with its address. */
@Component({
  imports: [FilterPanel],
  template: `
    <sk-filter-panel
      [sections]="[]"
      [active]="active()"
      [tags]="tags()"
      (tagToggled)="toggle($event)"
      (tagsRetried)="retries = retries + 1"
      (cleared)="chosen.set([])"
    />
  `,
})
class Host {
  readonly list = signal<TagsChoice['list']>(TAGS);
  readonly failed = signal(false);
  readonly tags = computed<TagsChoice>(() => ({
    ...{ list: this.list(), failed: this.failed(), max: 10 },
  }));
  readonly chosen = signal<string[]>([]);
  readonly active = computed(() => this.chosen().map((value) => ({ key: 'tag', value })));
  retries = 0;
  toggle(name: string) {
    this.chosen.update((all) =>
      all.some((one) => sameTag(one, name))
        ? all.filter((one) => !sameTag(one, name))
        : [...all, name],
    );
  }
}

async function render(
  o: { list?: TagsChoice['list']; chosen?: string[]; failed?: boolean; lang?: 'en' | 'ru' } = {},
) {
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([{ path: 'tags', children: [] }]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
    ],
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
  const rows = () => [...el.querySelectorAll<HTMLElement>('[data-test="filter-tag-row"]')];
  const nameOf = (row: Element) => row.querySelector('.name')!.textContent!.trim();
  const names = () => rows().map(nameOf);
  const box = (name: string) =>
    rows()
      .find((row) => nameOf(row) === name)
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? null;
  const ticked = () => names().filter((name) => box(name)!.checked);
  const press = async (node: HTMLElement | null) => {
    node!.focus();
    node!.click();
    await settle();
  };
  const search = async (text: string) => {
    const field = q('filter-tag-search') as HTMLInputElement;
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  return { host, q, names, box, ticked, press, search, settle };
}

describe('the filter by tags', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('offers eight tags on photos, most used first, and finds the rest', async () => {
    const v = await render({ list: [...crowd(12), ...TAGS] });
    expect(v.names()).toEqual([
      'Дача',
      'Tag 0',
      'Лето',
      'Tag 1',
      'Tag 2',
      'Tag 3',
      'Tag 4',
      'Tag 5',
    ]);
    await v.search('дач');
    expect(v.names()).toEqual(['Дача', 'Удача']);
    // Only on documents.
    await v.search('паспорт');
    expect(v.names()).toEqual([]);
    expect(v.q('filter-tags-nobody')!.textContent!.trim()).toBe('No such tag');
  });

  it('is a group with a name, and says that several are looked for all together', async () => {
    const v = await render({ lang: 'ru' });
    const group = v.q('filter-tags')!;
    expect(group.getAttribute('role')).toBe('group');
    expect(
      document.getElementById(group.getAttribute('aria-labelledby')!)!.textContent!.trim(),
    ).toBe('Теги');
    expect(v.q('filter-tag-search')!.getAttribute('aria-label')).toBe('Найти тег');
    await v.press(v.box('Дача'));
    expect(v.q('filter-tags-note')!.textContent!.trim()).toBe('');
    await v.press(v.box('Лето'));
    expect(v.host.chosen()).toEqual(['Дача', 'Лето']);
    expect(v.q('filter-tags-note')!.textContent!.trim()).toBe('Фото, у которых есть все эти теги');
  });

  it('chosen tags come first, stay in place when let go, and show even if nobody has them', async () => {
    // As the address has them: in another case, and one there is no more.
    const v = await render({ chosen: ['лето', 'Море'] });
    expect(v.names()).toEqual(['Лето', 'Море', 'Дача', 'Удача']);
    expect(v.ticked()).toEqual(['Лето', 'Море']);
    await v.press(v.box('Море'));
    await v.press(v.box('Лето'));
    expect(v.host.chosen()).toEqual([]);
    expect(v.names()).toEqual(['Лето', 'Море', 'Дача', 'Удача']);
  });

  it('at ten the others cannot be chosen, and it says so', async () => {
    const list = crowd(11);
    const v = await render({ list, chosen: list.slice(0, 10).map(({ name }) => name) });
    expect(v.box('Tag 10')!.disabled).toBe(true);
    expect(v.box('Tag 3')!.disabled).toBe(false);
    expect(v.q('filter-tags-note')!.textContent!.trim()).toBe('At most 10 tags');
  });

  it('no tags on photos and none chosen: no section', async () => {
    const v = await render({ list: [tag('Паспорт', 0)] });
    expect(v.q('filter-tags')).toBeNull();
    v.host.list.set(null);
    await v.settle();
    expect(v.q('filter-tags')).toBeNull();
    v.host.list.set(TAGS);
    await v.settle();
    expect(v.q('filter-tags')).not.toBeNull();
  });

  it('tags that did not load can be asked for again, and the chosen taken off', async () => {
    const v = await render({ list: null, failed: true, chosen: ['Дача'] });
    expect(v.q('filter-tags-failed')!.getAttribute('role')).toBe('alert');
    await v.press(v.q('filter-tags-retry'));
    expect(v.host.retries).toBe(1);
    v.host.list.set(TAGS);
    v.host.failed.set(false);
    await v.settle();
    expect(document.activeElement).toBe(v.q('filter-tag-search'));
    await v.press(v.box('Дача'));
    expect(v.host.chosen()).toEqual([]);
  });

  it('All tags leads to /tags with the state { from: "photos" }', async () => {
    const v = await render();
    await v.press(v.q('filter-tags-all'));
    const router = TestBed.inject(Router);
    expect(router.url).toBe('/tags');
    expect(router.lastSuccessfulNavigation()?.extras.state).toEqual({ from: 'photos' });
  });

  it('has no literal text', () => {
    expect(literalText(`${UI}/tags-filter.html`)).toBe('');
  });
});
