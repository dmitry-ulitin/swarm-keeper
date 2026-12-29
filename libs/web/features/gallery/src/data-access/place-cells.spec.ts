import { describe, expect, it } from 'vitest';
import { isCells, overlaps } from './place-cells';

describe('isCells', () => {
  it('knows the texts of the server', () => {
    for (const text of ['0.0.0', '12.2048.1361_2049.1361', '24.16777215.0']) {
      expect(isCells(text), text).toBe(true);
    }
    for (const text of ['', 'none', '12', '12.1', '25.0.0', '3.8.0', '3.1.0 ', '12.5.6_5.6']) {
      expect(isCells(text), text).toBe(false);
    }
    const ten = Array.from({ length: 10 }, (_, y) => `1.${y}`).join('_');
    expect(isCells(`12.${ten}`)).toBe(false);
    expect(isCells('12.2049.1361_2048.1361')).toBe(false);
  });
});

describe('overlaps', () => {
  it.each([
    ['a cell and itself', '3.2.5', '3.2.5', true],
    ['a cell and its neighbor', '3.2.5', '3.3.5', false],
    ['a cell and one inside it', '3.2.5', '5.11.23', true],
    ['a cell and one beside it, deeper', '3.2.5', '5.12.23', false],
    ['one of several', '3.2.5_7.7', '4.15.14', true],
    ['none of several', '3.2.5_7.7', '4.4.14_13.14', false],
    ['the whole world and anything', '0.0.0', '24.16777215.16777215', true],
    ['far down, past 32 bits', '24.16777215.3', '23.8388607.1', true],
  ])('%s', (_, a, b, expected) => {
    expect(overlaps(a, b)).toBe(expected);
    expect(overlaps(b, a)).toBe(expected);
  });

  it('nothing overlaps what is not cells', () => {
    expect(overlaps('none', '0.0.0')).toBe(false);
  });
});
