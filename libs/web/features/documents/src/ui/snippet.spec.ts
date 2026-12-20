import { describe, expect, it } from 'vitest';
import { snippetParts } from './snippet';

describe('snippetParts', () => {
  it('cuts the text into plain and marked parts', () => {
    expect(snippetParts('a ОВД b', [[2, 5]])).toEqual([
      { text: 'a ', mark: false },
      { text: 'ОВД', mark: true },
      { text: ' b', mark: false },
    ]);
  });

  it('gives one plain part without highlights', () => {
    expect(snippetParts('plain', [])).toEqual([{ text: 'plain', mark: false }]);
  });

  it('marks a range at the very end', () => {
    expect(snippetParts('ab', [[1, 2]])).toEqual([
      { text: 'a', mark: false },
      { text: 'b', mark: true },
    ]);
  });

  it('sorts and merges overlapping ranges, and clamps those out of bounds', () => {
    expect(
      snippetParts('abcdef', [
        [4, 9],
        [0, 2],
        [1, 3],
        [-2, 0],
      ]),
    ).toEqual([
      { text: 'abc', mark: true },
      { text: 'd', mark: false },
      { text: 'ef', mark: true },
    ]);
  });
});
