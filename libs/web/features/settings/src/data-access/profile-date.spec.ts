import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { ProfileDateAdapter, fromIsoDate, toIsoDate } from './profile-date';

function adapter(locale: string) {
  // NativeDateAdapter injects MAT_DATE_LOCALE.
  const a = TestBed.runInInjectionContext(() => new ProfileDateAdapter());
  a.setLocale(locale);
  return a;
}

describe('ProfileDateAdapter', () => {
  it('parses 31.12.1980 in ru and 12/31/1980 in en to the same local date', () => {
    const ru = adapter('ru').parse('31.12.1980', null);
    const en = adapter('en').parse('12/31/1980', null);
    expect(ru && toIsoDate(ru)).toBe('1980-12-31');
    expect(en && toIsoDate(en)).toBe('1980-12-31');
  });

  it('reads 31.02.1980 and free text as an invalid date, not as no date', () => {
    for (const [locale, text] of [
      ['ru', '31.02.1980'],
      ['ru', 'вчера'],
      ['en', '31.12.1980'],
    ] as const) {
      const a = adapter(locale);
      const parsed = a.parse(text, null);
      expect(parsed, text).not.toBeNull();
      expect(a.isValid(parsed!), text).toBe(false);
    }
  });

  it('an empty field is no date', () => {
    expect(adapter('ru').parse('', null)).toBeNull();
  });

  it('formats in the interface language', () => {
    expect(adapter('ru').format(fromIsoDate('1980-12-31'), {})).toBe('31.12.1980');
    expect(adapter('en').format(fromIsoDate('1980-12-31'), {})).toBe('12/31/1980');
  });
});

describe('ISO dates', () => {
  it('toIsoDate keeps the calendar day at local midnight', () => {
    expect(toIsoDate(new Date(1980, 11, 31))).toBe('1980-12-31');
    expect(toIsoDate(new Date(1980, 0, 1, 23, 59))).toBe('1980-01-01');
  });

  it('fromIsoDate is local midnight of that day', () => {
    const date = fromIsoDate('1980-12-31');
    expect([date.getFullYear(), date.getMonth(), date.getDate(), date.getHours()]).toEqual([
      1980, 11, 31, 0,
    ]);
  });
});
