import { describe, expect, it } from 'vitest';
import { matchPeople } from './match-people';

const PEOPLE = ['Бабушка Валя', 'Иван Петров', 'Пётр', 'Семён'].map((name) => ({
  name,
}));
const names = (text: string) => matchPeople(PEOPLE, text).map(({ name }) => name);

describe('matchPeople', () => {
  it('finds a part of a name in any case, е for ё too, names that begin so first', () => {
    expect(names('петр')).toEqual(['Пётр', 'Иван Петров']);
    expect(names('ПЁТР')).toEqual(['Пётр', 'Иван Петров']);
    expect(names(' семен ')).toEqual(['Семён']);
    expect(names('вал')).toEqual(['Бабушка Валя']);
    expect(names('нет')).toEqual([]);
  });

  it('without a text finds everybody, in the order given', () => {
    expect(names(' ')).toEqual(PEOPLE.map(({ name }) => name));
  });
});
