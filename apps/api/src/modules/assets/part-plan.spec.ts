import { describe, expect, it } from 'vitest';
import { MAX_PARTS, MIN_PART_SIZE, partPlan } from './part-plan.js';

const MiB = 1024 * 1024;

describe('partPlan', () => {
  it('uses one part, a single PUT, up to 16 MiB', () => {
    expect(partPlan(1)).toEqual({ partSize: 16 * MiB, partCount: 1 });
    expect(partPlan(16 * MiB)).toEqual({ partSize: 16 * MiB, partCount: 1 });
  });

  it('splits one byte over into two 16 MiB parts', () => {
    expect(partPlan(16 * MiB + 1)).toEqual({ partSize: 16 * MiB, partCount: 2 });
  });

  it('grows the part size in whole MiB to stay within 10 000 parts', () => {
    const { partSize, partCount } = partPlan(20 * 1024 ** 3);
    expect(MIN_PART_SIZE).toBe(16 * MiB);
    expect(MAX_PARTS).toBe(10_000);
    expect(partCount).toBeLessThanOrEqual(MAX_PARTS);
    expect(partSize % MiB).toBe(0);
    expect(partSize * partCount).toBeGreaterThanOrEqual(20 * 1024 ** 3);
  });
});
