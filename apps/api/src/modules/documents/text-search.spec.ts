import { describe, expect, it } from 'vitest';
import { highlightRanges, searchWords } from './text-search.js';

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

describe('highlightRanges', () => {
  it('strips the markers and gives UTF-16 ranges of the stripped text', () => {
    expect(highlightRanges('a \u0002Паспорт\u0003 b 😀 \u0002x\u0003')).toEqual({
      text: 'a Паспорт b 😀 x',
      highlights: [
        [2, 9],
        [15, 16],
      ],
    });
  });

  it('gives no ranges for text without markers, and ignores a stray end marker', () => {
    expect(highlightRanges('plain')).toEqual({ text: 'plain', highlights: [] });
    expect(highlightRanges('a\u0003b')).toEqual({ text: 'ab', highlights: [] });
  });
});
