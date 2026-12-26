import { describe, expect, it } from 'vitest';
import { similarity } from './engine/face-engine.js';
import { Averages, GROUP_AT, MAX_PROTOTYPES, SUGGEST_AT, clusters } from './grouping.js';
import { vector } from './testing.js';

const NOISE = 0.5;
const none = new Set<string>();

describe('Averages', () => {
  it('compares a layer with the family and with itself only', () => {
    const averages = new Averages();
    averages.add('family', null, vector(1), 1);
    averages.add('a', 'owner-a', vector(2), 1);
    averages.add('b', 'owner-b', vector(3), 1);
    const best = (seed: number, layer: string | null) =>
      averages.nearest(vector(seed), layer) ?? { id: null, similarity: 0 };

    // The family's layer never sees an owner's average, however alike.
    expect(best(1, null)).toEqual({ id: 'family', similarity: expect.closeTo(1, 4) });
    for (const seed of [2, 3]) {
      expect(best(seed, null).id).toBe('family');
      expect(best(seed, null).similarity).toBeLessThan(0.3);
    }
    // An owner sees the family's and their own, not another owner's.
    expect(best(1, 'owner-a').id).toBe('family');
    expect(best(2, 'owner-a')).toEqual({ id: 'a', similarity: expect.closeTo(1, 4) });
    expect(best(3, 'owner-a').similarity).toBeLessThan(0.3);
    expect(best(3, 'owner-b').id).toBe('b');
  });

  it('gives the next best when the best is not allowed, and null when nobody is', () => {
    const averages = new Averages();
    averages.add('near', null, vector(1), 1);
    averages.add('next', null, vector(1, NOISE), 1);
    averages.add('near', null, vector(1, NOISE), 1);
    expect(averages.nearest(vector(1), null, none)?.id).toBe('near');
    const next = averages.nearest(vector(1), null, new Set(['near']));
    expect(next?.id).toBe('next');
    expect(next?.similarity).toBeGreaterThan(SUGGEST_AT);
    expect(averages.nearest(vector(1), null, new Set(['near', 'next']))).toBeNull();
    expect(new Averages().nearest(vector(1), null)).toBeNull();
  });

  it('an average moves towards what joins it, the less the larger it is', () => {
    const averages = new Averages();
    averages.add('small', null, vector(1), 1);
    averages.add('large', null, vector(1), 99);
    for (const id of ['small', 'large']) averages.join(id, vector(2));
    const small = averages.of('small')!;
    const large = averages.of('large')!;
    expect([small.size, large.size]).toEqual([2, 100]);
    expect(similarity(small.vector, vector(2))).toBeCloseTo(Math.SQRT1_2, 1);
    expect(similarity(large.vector, vector(2))).toBeLessThan(0.1);
    expect(similarity(small.vector, small.vector)).toBeCloseTo(1, 4);
  });

  it('keeps any number of averages', () => {
    const averages = new Averages();
    for (let i = 0; i < 300; i++) averages.add(`${i}`, null, vector(i + 1), 1);
    expect(averages.nearest(vector(1), null)?.id).toBe('0');
    expect(averages.nearest(vector(300), null)?.id).toBe('299');
  });
});

describe('clusters', () => {
  it('makes one average for each of two people, the largest first', () => {
    const of = (seed: number, n: number) => Array.from({ length: n }, () => vector(seed, NOISE));
    const [three, five] = [of(1, 3), of(2, 5)];
    const mixed = [three[0], five[0], five[1], three[1], five[2], three[2], five[3], five[4]];
    const made = clusters(mixed);
    expect(made.map((c) => c.size)).toEqual([5, 3]);
    expect(similarity(made[0].vector, vector(2))).toBeGreaterThan(0.9);
    expect(similarity(made[1].vector, vector(1))).toBeGreaterThan(0.85);
    expect(clusters([])).toEqual([]);
  });

  it('keeps 30 at most, dropping the smallest', () => {
    const people = Array.from({ length: 40 }, (_, i) => vector(i + 1));
    const made = clusters([...people, vector(40, NOISE)]);
    expect(made).toHaveLength(MAX_PROTOTYPES);
    expect(MAX_PROTOTYPES).toBe(30);
    expect(made.map((c) => c.size)).toEqual([2, ...Array(29).fill(1)]);
  });
});

it('the thresholds measured for the plan', () => {
  expect([SUGGEST_AT, GROUP_AT]).toEqual([0.45, 0.5]);
});
