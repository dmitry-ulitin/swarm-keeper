import { describe, expect, it } from 'vitest';
import { endsBefore, parsePartialDate } from './partial-date.js';

const now = new Date('2026-12-26T12:00:00Z');
const birth = (value: unknown) => parsePartialDate(value, { yearless: true, now });

describe('partial dates', () => {
  it.each(['1000', '1921', '1921-03', '2024-02-29', '--02-29', '2026-12-27'])(
    '%s is a date, returned as it is',
    (value) => expect(birth(value)).toBe(value),
  );

  it.each([
    '999',
    '0999',
    '1921-13',
    '1921-02-29',
    '--02-30',
    '--13-01',
    '2026-12-28',
    '2027',
    '2027-01',
    '12.03.1921',
    '',
    '1921 ',
    1921,
    null,
  ])('%s is not', (value) => expect(birth(value)).toBeNull());

  it('a day without a year is refused where a year is needed', () => {
    expect(parsePartialDate('--03-12', { yearless: false, now })).toBeNull();
    expect(parsePartialDate('1921', { yearless: false, now })).toBe('1921');
  });

  it.each([
    ['1944', '1945', true],
    ['1944', '1944-05', false],
    ['1944-04', '1944-05-01', true],
    ['1944-05-02', '1944-05-01', false],
    ['1944', '--05-01', false],
  ])('death %s before birth %s: %s', (death, born, expected) =>
    expect(endsBefore(death, born)).toBe(expected),
  );
});
