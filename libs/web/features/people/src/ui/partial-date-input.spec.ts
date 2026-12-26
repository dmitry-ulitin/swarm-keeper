import { describe, expect, it } from 'vitest';
import { joinDate, splitDate } from './partial-date-input';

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
