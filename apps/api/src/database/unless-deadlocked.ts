import { setTimeout } from 'node:timers/promises';

/** How often a write is tried, at most. */
const TRIES = 4;
/** Up to this many milliseconds between them, so that two do not collide again in step. */
const APART = 50;

/** PostgreSQL ended this transaction because it and another waited for each other. */
const isDeadlock = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '40P01';

/**
 * Runs a write, a whole transaction, again when it was ended by a deadlock: nothing of it is
 * left, and by then the other one is through. For writes that lock many rows others also lock.
 */
export async function unlessDeadlocked<T>(write: () => Promise<T>): Promise<T> {
  for (let tried = 1; ; tried++) {
    try {
      return await write();
    } catch (error) {
      if (!isDeadlock(error) || tried === TRIES) throw error;
      await setTimeout(Math.random() * APART);
    }
  }
}
