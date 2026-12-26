import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormField, form } from '@angular/forms/signals';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it } from 'vitest';
import { PartialDateInput } from '../ui';
import { UI, fileLoader, literalText, tick } from './testing';

// Here, not beside the control: it needs the feature's translations.
@Component({
  imports: [PartialDateInput, FormField],
  template: `<sk-partial-date-input
    label="Дата рождения"
    lang="ru"
    [yearless]="true"
    [formField]="dateForm.date"
  />`,
})
class Host {
  readonly model = signal<{ date: string | null }>({ date: '1921-03' });
  readonly dateForm = form(this.model);
}

describe('PartialDateInput', () => {
  async function render() {
    TestBed.configureTestingModule({
      providers: [provideWebCore(), fileLoader, provideTranslocoScope('people')],
    });
    TestBed.inject(AppearanceService).setLang('ru');
    const fixture = TestBed.createComponent(Host);
    const settle = async () => {
      await tick();
      fixture.detectChanges();
      await tick();
    };
    await settle();
    const el = fixture.nativeElement as HTMLElement;
    const part = (name: string) =>
      el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-test="date-${name}"]`)!;
    const set = async (name: string, value: string) => {
      part(name).value = value;
      part(name).dispatchEvent(new Event(name === 'month' ? 'change' : 'input'));
      await settle();
    };
    const error = () => el.querySelector('[data-test="date-error"]')?.textContent?.trim() ?? null;
    return { el, part, set, error, host: fixture.componentInstance, settle };
  }

  it('opens filled in, months in the words of the language', async () => {
    const { el, part } = await render();
    expect(part('month').value).toBe('03');
    expect(part('year').value).toBe('1921');
    expect(part('day').value).toBe('');
    expect(el.querySelectorAll('option')[3]?.textContent?.trim()).toBe('март');
    expect(el.querySelectorAll('option')).toHaveLength(13);
    expect(el.querySelector('legend')?.textContent).toContain('Дата рождения');
  });

  it('gives the form what is typed', async () => {
    const { set, host } = await render();
    await set('day', '12');
    expect(host.model().date).toBe('1921-03-12');
    await set('year', '');
    expect(host.model().date).toBe('--03-12');
  });

  it('a wrong date makes the form invalid, and is pointed out once the field is left', async () => {
    const { el, set, host, error, settle } = await render();
    await set('day', '31');
    await set('month', '02');
    expect(host.dateForm().invalid()).toBe(true);
    expect(error()).toBeNull();
    el.querySelector('fieldset')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await settle();
    expect(error()).toBe('Такого дня нет');
    await set('day', '28');
    expect(host.dateForm().invalid()).toBe(false);
    expect(error()).toBeNull();
    expect(host.model().date).toBe('1921-02-28');
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${UI}/partial-date-input.html`)).toBe('');
  });
});
