import { describe, expect, it } from 'vitest';
import { MAX_TAGS, addTag, sameTag, suggestTags } from './tags';

describe('addTag', () => {
  it('trims, keeps the first spelling of a tag in any case, and caps the list', () => {
    expect(addTag(['Паспорт'], '  паспорт ')).toEqual(['Паспорт']);
    expect(addTag(['Паспорт'], ' Архив ')).toEqual(['Паспорт', 'Архив']);
    expect(addTag([], '   ')).toEqual([]);
    expect(addTag([], 'x'.repeat(101))).toEqual([]);
    const full = Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`);
    expect(addTag(full, 'one more')).toBe(full);
  });
});

it('sameTag: in any case, spaces around aside', () => {
  expect(sameTag('Дача', ' дАЧА ')).toBe(true);
  expect(sameTag('Дача', 'Дачи')).toBe(false);
});

describe('suggestTags', () => {
  it('offers what has the text and is not chosen, in the order given, eight at most', () => {
    expect(suggestTags(['Лето', 'Дача', 'Удача'], ['лето'], ' ДАЧ ')).toEqual(['Дача', 'Удача']);
    expect(suggestTags(['Лето', 'Дача'], ['лето'], '')).toEqual(['Дача']);
    const many = Array.from({ length: 12 }, (_, i) => `t${i}`);
    expect(suggestTags(many, [], 't')).toEqual(many.slice(0, 8));
  });
});
