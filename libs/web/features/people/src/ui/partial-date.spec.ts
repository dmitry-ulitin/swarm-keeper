import { describe, expect, it } from 'vitest';
import { formatPartialDate } from './partial-date';

describe('formatPartialDate', () => {
  it.each([
    ['1921', '1921', '1921'],
    ['1921-03', 'март 1921 г.', 'March 1921'],
    ['1921-03-12', '12 марта 1921 г.', 'March 12, 1921'],
    ['--03-12', '12 марта', 'March 12'],
    ['--02-29', '29 февраля', 'February 29'],
    ['1000-01-01', '1 января 1000 г.', 'January 1, 1000'],
  ])('%s: %s, %s', (value, ru, en) => {
    expect(formatPartialDate(value, 'ru').replace(/\u00a0/g, ' ')).toBe(ru);
    expect(formatPartialDate(value, 'en')).toBe(en);
  });
});
