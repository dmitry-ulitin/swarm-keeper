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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TagField } from './tag-field';

// ng test runs from apps/web.
class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return Promise.resolve(
      JSON.parse(readFileSync(`src/i18n/${path}.json`, 'utf8')) as Translation,
    );
  }
}

@Component({
  imports: [TagField],
  template: `<sk-tag-field
    [suggestions]="['Дача', 'Лето', 'Удача']"
    [chosen]="chosen()"
    [full]="full()"
    (picked)="picked.push($event)"
  />`,
})
class Host {
  readonly chosen = signal<string[]>([]);
  readonly full = signal(false);
  readonly picked: string[] = [];
  readonly field = viewChild.required(TagField);
}

async function render() {
  TestBed.configureTestingModule({
    providers: [
      provideTransloco({ config: { availableLangs: ['en', 'ru'], defaultLang: 'ru' } }),
      { provide: TRANSLOCO_LOADER, useClass: FileLoader },
    ],
  });
  TestBed.inject(TranslocoService).setActiveLang('ru');
  const fixture = TestBed.createComponent(Host);
  const host = fixture.componentInstance;
  document.body.append(fixture.nativeElement);
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  await settle();
  const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
    '[data-test="tag-field"]',
  )!;
  const type = async (text: string) => {
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  const press = async (key: 'Enter' | 'Escape' | 'ArrowDown') => {
    const keyCode = { Enter: 13, Escape: 27, ArrowDown: 40 }[key];
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'keyCode', { value: keyCode });
    input.dispatchEvent(event);
    await settle();
  };
  const options = () =>
    [...document.querySelectorAll('[data-test="tag-option"]')].map((o) => o.textContent.trim());
  return { host, input, type, press, options, settle };
}

describe('TagField', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('Enter and a comma emit the trimmed text and clear the field; an empty one emits nothing', async () => {
    const { host, input, type, press } = await render();
    await type('  Море ');
    await press('Enter');
    expect([host.picked, input.value]).toEqual([['Море'], '']);
    await type('Горы,');
    expect([host.picked, input.value]).toEqual([['Море', 'Горы'], '']);
    // Pasted, or typed on a phone: whatever is before the last comma is entered.
    await type('Река, лес ,по');
    expect([host.picked.slice(2), input.value]).toEqual([['Река', 'лес'], 'по']);
    host.picked.length = 0;
    await type('  ');
    await press('Enter');
    await type(' , ');
    expect(host.picked).toEqual([]);
  });

  it('offers tags in use that are not chosen, in any case, and emits the one picked', async () => {
    const { host, input, type, options, settle } = await render();
    host.chosen.set(['ДАЧА']);
    await type('дач');
    expect(options()).toEqual(['Удача']);
    document.querySelector<HTMLElement>('[data-test="tag-option"]')!.click();
    await settle();
    expect([host.picked, input.value]).toEqual([['Удача'], '']);
  });

  it('Enter on an option takes the option, once', async () => {
    const { host, type, press } = await render();
    await type('дач');
    await press('ArrowDown');
    await press('Enter');
    expect(host.picked).toEqual(['Дача']);
  });

  it('Escape closes the list first, and only then reaches the page', async () => {
    const { type, press, options } = await render();
    const page = vi.fn();
    document.addEventListener('keydown', page);
    await type('дач');
    expect(options()).not.toEqual([]);
    await press('Escape');
    expect(options()).toEqual([]);
    expect(page).not.toHaveBeenCalled();
    await press('Escape');
    expect(page).toHaveBeenCalledOnce();
    document.removeEventListener('keydown', page);
  });

  it('take() gives what was typed and not entered', async () => {
    const { host, input, type } = await render();
    await type(' Море ');
    expect(host.field().take()).toBe('Море');
    expect(input.value).toBe('');
    expect(host.field().take()).toBe('');
    expect(host.picked).toEqual([]);
  });

  it('pending is what take() would give', async () => {
    const { host, type } = await render();
    expect(host.field().pending()).toBe('');
    await type(' Море ');
    expect(host.field().pending()).toBe('Море');
    host.field().take();
    expect(host.field().pending()).toBe('');
  });

  it('full: disabled, with its reason as the placeholder', async () => {
    const { host, input, settle } = await render();
    expect(input.placeholder).toBe('Добавить тег');
    expect(input.getAttribute('aria-label')).toBe('Добавить тег');
    host.full.set(true);
    await settle();
    expect(input.disabled).toBe(true);
    expect(input.placeholder).toBe('Не больше 20 тегов');
  });
});
