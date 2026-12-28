import { describe, expect, it } from 'vitest';
import { highlightRanges } from './text-search.js';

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
