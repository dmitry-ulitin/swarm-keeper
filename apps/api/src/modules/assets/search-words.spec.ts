import { describe, expect, it } from 'vitest';
import { searchWords } from './search-words.js';

describe('searchWords', () => {
  it('keeps runs of letters and digits, lower-cased, ё as е, two letters or more', () => {
    expect(searchWords('Свидетельство о Рождении, ёлка!')).toEqual([
      'свидетельство',
      'рождении',
      'елка',
    ]);
    expect(searchWords('Birth-certificate 1956 №5')).toEqual(['birth', 'certificate', '1956']);
  });

  it('turns query syntax into separators, never operators', () => {
    expect(searchWords("&|!:* ' \\ () <->")).toEqual([]);
    expect(searchWords('ab&cd:*')).toEqual(['ab', 'cd']);
  });

  it('keeps the first 8 words', () => {
    expect(searchWords('aa bb cc dd ee ff gg hh ii jj')).toEqual([
      'aa',
      'bb',
      'cc',
      'dd',
      'ee',
      'ff',
      'gg',
      'hh',
    ]);
  });
});
