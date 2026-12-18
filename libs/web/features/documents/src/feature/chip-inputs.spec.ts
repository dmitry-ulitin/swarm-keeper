import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it } from 'vitest';
import { MAX_LINKS, type PersonRef, PersonInput, TagInput, addPerson, addTag } from '../ui';
import { UI, fileLoader, literalText } from './testing';

describe('addTag', () => {
  it('trims, keeps the first spelling of a tag in any case, and caps the list', () => {
    expect(addTag(['Паспорт'], '  паспорт ')).toEqual(['Паспорт']);
    expect(addTag(['Паспорт'], ' Архив ')).toEqual(['Паспорт', 'Архив']);
    expect(addTag([], '   ')).toEqual([]);
    expect(addTag([], 'x'.repeat(101))).toEqual([]);
    const full = Array.from({ length: MAX_LINKS }, (_, i) => `t${i}`);
    expect(addTag(full, 'one more')).toBe(full);
  });
});

describe('addPerson', () => {
  it('adds a person once and caps the list', () => {
    const ivan: PersonRef = { id: 'p1', name: 'Иван' };
    expect(addPerson([ivan], ivan)).toEqual([ivan]);
    expect(addPerson([], ivan)).toEqual([ivan]);
    const full = Array.from({ length: MAX_LINKS }, (_, i) => ({ id: `p${i}`, name: `${i}` }));
    expect(addPerson(full, ivan)).toBe(full);
  });
});

@Component({
  imports: [TagInput, PersonInput],
  template: `
    <sk-tag-input [(tags)]="tags" [suggestions]="suggestions" />
    <sk-person-input [(people)]="chosen" [options]="options" (create)="created.set($event)" />
  `,
})
class Host {
  readonly tags = signal<string[]>(['Паспорт']);
  readonly suggestions = ['Паспорт', 'Архив'];
  readonly chosen = signal<PersonRef[]>([]);
  readonly options: PersonRef[] = [{ id: 'p1', name: 'Иван Петрович' }];
  readonly created = signal<string | null>(null);
}

async function render() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [provideWebCore(), provideIcons(), fileLoader, provideTranslocoScope('documents')],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  return { fixture, el: fixture.nativeElement as HTMLElement, host: fixture.componentInstance };
}

function type(input: HTMLInputElement, text: string, key: string) {
  input.focus();
  input.value = text;
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key, keyCode: key === 'Enter' ? 13 : 188, bubbles: true }),
  );
}

describe('TagInput', () => {
  it('adds a tag on Enter or comma, never a duplicate in another case', async () => {
    const { fixture, el, host } = await render();
    const input = el.querySelector<HTMLInputElement>('[data-test="tag-input"]')!;
    type(input, 'архив', 'Enter');
    await fixture.whenStable();
    type(input, 'ПАСПОРТ', ',');
    await fixture.whenStable();
    expect(host.tags()).toEqual(['Паспорт', 'архив']);
    expect(el.querySelectorAll('[data-test="tag"]').length).toBe(2);
  });

  it('removes a tag with its button', async () => {
    const { fixture, el, host } = await render();
    el.querySelector<HTMLButtonElement>('[data-test="tag"] button')!.click();
    await fixture.whenStable();
    expect(host.tags()).toEqual([]);
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${UI}/tag-input.html`)).toBe('');
  });
});

describe('PersonInput', () => {
  it('offers to add a typed name that is not a person yet', async () => {
    const { fixture, el, host } = await render();
    const input = el.querySelector<HTMLInputElement>('[data-test="person-input"]')!;
    input.focus();
    input.value = 'Мария';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    const add = document.querySelector<HTMLElement>('[data-test="person-add"]');
    expect(add?.textContent).toContain('Add “Мария”');
    add!.click();
    await fixture.whenStable();
    expect(host.created()).toBe('Мария');
  });

  it('picks an existing person from the list', async () => {
    const { fixture, el, host } = await render();
    const input = el.querySelector<HTMLInputElement>('[data-test="person-input"]')!;
    input.focus();
    input.value = 'иван петрович';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    // The name is someone's already (any case): no "Add".
    expect(document.querySelector('[data-test="person-add"]')).toBeNull();
    document.querySelector<HTMLElement>('[data-test="person-option"]')!.click();
    await fixture.whenStable();
    expect(host.chosen()).toEqual([{ id: 'p1', name: 'Иван Петрович' }]);
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${UI}/person-input.html`)).toBe('');
  });
});
