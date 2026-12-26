import { describe, expect, it, vi } from 'vitest';
import { unlessDeadlocked } from './unless-deadlocked.js';

const deadlock = () => Object.assign(new Error('deadlock detected'), { code: '40P01' });

describe('unlessDeadlocked', () => {
  it('writes again after a deadlock', async () => {
    const write = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(deadlock())
      .mockRejectedValueOnce(deadlock())
      .mockResolvedValue('done');
    expect(await unlessDeadlocked(write)).toBe('done');
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('gives up after a few times, and at once on anything else', async () => {
    const stuck = vi.fn(() => Promise.reject(deadlock()));
    await expect(unlessDeadlocked(stuck)).rejects.toThrow('deadlock detected');
    expect(stuck).toHaveBeenCalledTimes(4);
    const broken = vi.fn(() => Promise.reject(new Error('boom')));
    await expect(unlessDeadlocked(broken)).rejects.toThrow('boom');
    expect(broken).toHaveBeenCalledTimes(1);
  });
});
