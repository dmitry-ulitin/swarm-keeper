import { describe, expect, it } from 'vitest';
import { cellsText, parseCells } from './place-cells.js';

describe('the text of cells', () => {
  it.each([
    ['0.0.0', { level: 0, cells: [{ x: 0, y: 0 }] }],
    ['24.16777215.0', { level: 24, cells: [{ x: 16777215, y: 0 }] }],
    [
      '12.2048.1361_2049.1360_2049.1361',
      {
        level: 12,
        cells: [
          { x: 2048, y: 1361 },
          { x: 2049, y: 1360 },
          { x: 2049, y: 1361 },
        ],
      },
    ],
  ])('%s reads and writes the same', (text, cells) => {
    expect(parseCells(text)).toEqual(cells);
    expect(cellsText(cells)).toBe(text);
  });

  it('writes cells in one order, whatever theirs', () => {
    const cells = [
      { x: 3, y: 1 },
      { x: 2, y: 9 },
      { x: 3, y: 0 },
      { x: 10, y: 0 },
    ];
    expect(cellsText({ level: 4, cells })).toBe('4.2.9_3.0_3.1_10.0');
  });

  it.each([
    ['not in order', '12.2049.1361_2048.1361'],
    ['not in order below one another', '12.5.7_5.6'],
    ['the same cell twice', '12.5.6_5.6'],
    ['more than nine cells', `12.${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((y) => `1.${y}`).join('_')}`],
    ['a level too deep', '25.0.0'],
    ['a cell past the edge', '3.8.0'],
    ['a cell below the edge', '3.0.8'],
    ['a negative cell', '3.-1.0'],
    ['a zero in front', '3.01.0'],
    ['a space', ' 3.1.0'],
    ['a line break at the end', '3.1.0\n'],
    ['no row', '3.1'],
    ['no cells', '3'],
    ['nothing', ''],
    ['the word for no place', 'none'],
  ])('refuses %s', (_, text) => {
    expect(parseCells(text)).toBeNull();
  });
});
