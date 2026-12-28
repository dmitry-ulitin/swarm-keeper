import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it } from 'vitest';
import { PhotoTags } from '../ui';
import { UI, fileLoader, literalText } from './testing';

async function render(
  tags: readonly string[],
  look: { canEdit?: boolean; suggestions?: readonly string[] } = {},
) {
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      provideRouter([]),
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const fixture = TestBed.createComponent(PhotoTags);
  const { componentRef, componentInstance: part } = fixture;
  componentRef.setInput('tags', tags);
  for (const [name, value] of Object.entries(look)) componentRef.setInput(name, value);
  const said: string[] = [];
  part.added.subscribe((tag) => said.push(`+${tag}`));
  part.removed.subscribe((tag) => said.push(`-${tag}`));
  part.opening.subscribe(() => said.push('open'));
  const el = fixture.nativeElement as HTMLElement;
  document.body.append(el);
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  await settle();
  const all = (name: string) => [...el.querySelectorAll<HTMLElement>(`[data-test="${name}"]`)];
  const q = (name: string) => all(name)[0] ?? null;
  const press = async (target: HTMLElement) => {
    target.focus();
    target.click();
    await settle();
  };
  const set = async (value: readonly string[]) => {
    componentRef.setInput('tags', value);
    await settle();
  };
  const key = async (name: string) => {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'keyCode', { value: name === 'Escape' ? 27 : 13 });
    q('tag-field')!.dispatchEvent(event);
    await settle();
  };
  return { el, all, q, press, set, key, said, settle };
}

describe('PhotoTags', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('a tag is a link to /?tag=<name> alone, whatever filter the viewer is under', async () => {
    const { all } = await render(['Дача', 'R&D, 50%']);
    const hrefs = all('photo-tag').map((link) => new URL((link as HTMLAnchorElement).href));
    expect(hrefs.map(({ pathname }) => pathname)).toEqual(['/', '/']);
    expect(hrefs.map(({ searchParams }) => [...searchParams])).toEqual([
      [['tag', 'Дача']],
      [['tag', 'R&D, 50%']],
    ]);
  });

  it('without the right: links only; without tags too: nothing in the DOM', async () => {
    const { el, q, set } = await render(['Дача']);
    expect(q('photo-tag')!.textContent.trim()).toBe('Дача');
    expect(el.querySelector('button')).toBeNull();
    await set([]);
    expect(el.children).toHaveLength(0);
  });

  it('the cross removes, the field adds; after a removal the focus goes to the next tag, else to + tag', async () => {
    const { all, q, press, set, key, said } = await render(['Волга', 'Дача'], {
      canEdit: true,
      suggestions: ['Лето', 'Дача'],
    });
    expect(all('photo-tag-remove').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Remove the tag Волга',
      'Remove the tag Дача',
    ]);
    await press(all('photo-tag-remove')[0]!);
    expect(said).toEqual(['-Волга']);
    await set(['Дача']);
    expect(document.activeElement).toBe(q('photo-tag-remove'));
    await press(q('photo-tag-remove')!);
    await set([]);
    expect(document.activeElement).toBe(q('photo-tag-add'));
    said.length = 0;

    await press(q('photo-tag-add')!);
    expect(said).toEqual(['open']);
    const field = q('tag-field') as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    field.value = 'Лес,';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(said).toEqual(['open', '+Лес']);
    await set(['Лес']);
    // One tag already there in another case is not sent again.
    field.value = 'лЕС,';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(said).toEqual(['open', '+Лес']);
    expect(document.activeElement).toBe(field);
    // The first closes the suggestions.
    await key('Escape');
    await key('Escape');
    expect(q('tag-field')).toBeNull();
    expect(document.activeElement).toBe(q('photo-tag-add'));
  });

  it('Escape closes the suggestions first and leaves what was typed; then the field', async () => {
    const { q, press, key, settle } = await render([], { canEdit: true, suggestions: ['Дача'] });
    await press(q('photo-tag-add')!);
    const field = q('tag-field') as HTMLInputElement;
    field.value = 'дач';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(document.querySelector('[data-test="tag-option"]')).not.toBeNull();
    await key('Escape');
    expect(document.querySelector('[data-test="tag-option"]')).toBeNull();
    expect((q('tag-field') as HTMLInputElement | null)?.value).toBe('дач');
    await key('Escape');
    expect(q('tag-field')).toBeNull();
  });

  it('a removal answered late does not take the focus from where it went meanwhile', async () => {
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    const { all, press, set } = await render(['Волга', 'Дача'], { canEdit: true });
    await press(all('photo-tag-remove')[0]!);
    elsewhere.focus();
    await set(['Дача']);
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it('with 20 tags there is no field, and it says why', async () => {
    const many = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const { q, press, set } = await render(many.slice(1), { canEdit: true });
    await press(q('photo-tag-add')!);
    await set(many);
    expect(q('tag-field')).toBeNull();
    expect(q('photo-tag-add')).toBeNull();
    expect(q('photo-tags-full')!.textContent.trim()).toBe('20 tags at most');
    expect(document.activeElement).toBe(q('photo-tags-full'));
  });

  it('no literal text in templates', () => {
    expect(literalText(`${UI}/photo-tags.html`)).toBe('');
  });
});
