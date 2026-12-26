import { describe, expect, it } from 'vitest';
import { fullName, lifeYears } from './person-names';

const valya = { surname: 'Петрова', firstName: 'Валентина', middleName: 'Сергеевна' };

describe('fullName', () => {
  it('goes in the order of the language', () => {
    expect(fullName(valya, 'ru')).toBe('Петрова Валентина Сергеевна');
    expect(fullName(valya, 'en')).toBe('Валентина Сергеевна Петрова');
  });

  it('leaves out what is not known', () => {
    expect(fullName({ surname: 'Петрова', firstName: 'Валентина', middleName: null }, 'en')).toBe(
      'Валентина Петрова',
    );
    expect(fullName({ surname: null, firstName: null, middleName: null }, 'ru')).toBe('');
  });
});

describe('lifeYears', () => {
  it.each([
    ['1948-03-12', null, '1948'],
    ['1921', '1944-05', '1921 – 1944'],
    [null, '1944', '… – 1944'],
    ['--03-12', '1944', '… – 1944'],
    ['--03-12', null, ''],
    [null, null, ''],
  ])('%s, %s: “%s”', (birth, death, years) => expect(lifeYears(birth, death)).toBe(years));
});
