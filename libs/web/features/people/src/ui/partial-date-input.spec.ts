import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormField, form } from '@angular/forms/signals';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it } from 'vitest';
// Test helpers of the feature layer: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/dependency-rule
import { UI, fileLoader, literalText, tick } from '../feature/testing';
import { PartialDateInput, joinDate, splitDate } from './partial-date-input';

const today = '2026-12-26';
const join = (day: string, month: string, year: string, yearless = true) =>
  joinDate({ day, month, year }, { yearless, today });

describe('joinDate', () => {
  it.each([
    ['12', '03', '1921', '1921-03-12'],
    ['', '03', '1921', '1921-03'],
    ['', '', '1921', '1921'],
    ['12', '03', '', '--03-12'],
    ['29', '02', '', '--02-29'],
    ['5', '12', '2026', '2026-12-05'],
    ['26', '12', '2026', '2026-12-26'],
    ['', '', '', null],
  ])('%s %s %s: %s', (day, month, year, value) =>
    expect(join(day, month, year)).toEqual({ value }),
  );

  it.each([
    ['12', '', '1921', 'noMonth'],
    ['12', '', '', 'noMonth'],
    ['', '03', '', 'incomplete'],
    ['31', '02', '1921', 'unreal'],
    ['29', '02', '1921', 'unreal'],
    ['31', '02', '', 'unreal'],
    ['0', '02', '1921', 'unreal'],
    ['27', '12', '2026', 'future'],
    ['', '', '2027', 'future'],
    ['', '', '192', 'year'],
    ['', '', '0999', 'year'],
    ['', '', 'abcd', 'year'],
    ['x', '03', '1921', 'unreal'],
  ])('%s %s %s is wrong: %s', (day, month, year, error) =>
    expect(join(day, month, year)).toEqual({ error }),
  );

  it('a date that needs its year says so', () => {
    expect(join('12', '03', '', false)).toEqual({ error: 'noYear' });
    expect(join('', '03', '', false)).toEqual({ error: 'noYear' });
    expect(join('', '', '', false)).toEqual({ value: null });
  });

  it('splits what it joins', () => {
    expect(splitDate('1921-03-12')).toEqual({ day: '12', month: '03', year: '1921' });
    expect(splitDate('1921-03')).toEqual({ day: '', month: '03', year: '1921' });
    expect(splitDate('1921')).toEqual({ day: '', month: '', year: '1921' });
    expect(splitDate('--03-02')).toEqual({ day: '2', month: '03', year: '' });
    expect(splitDate(null)).toEqual({ day: '', month: '', year: '' });
  });
});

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
