import { DestroyRef, inject } from '@angular/core';

/** Between one question and the next: what follows from an answer takes the archive seconds. */
const STEPS = [5_000, 10_000, 20_000, 40_000, 60_000];
/** The page must have been left alone this long, or it is looked at again after as much. */
export const QUIET_MS = 1_500;

const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove'] as const;

/**
 * Asks again now and then, less and less often, while something is expected (`waiting`) and for a
 * while after each `soon()`. Only when the page is in view, nobody has touched it for a moment
 * and `quiet` agrees. That may be over by the time the answer comes: `ask` is given `calm` to
 * look again, and says false when it dropped the answer. Call it in an injection context.
 */
export function keepFresh(o: {
  waiting: () => boolean;
  quiet: () => boolean;
  ask: (calm: () => boolean) => Promise<boolean>;
}): { soon: () => void } {
  let step = STEPS.length;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let touched = 0;

  function plan(ms: number): void {
    clearTimeout(timer);
    timer = setTimeout(() => void look(), ms);
  }

  const calm = () => !events.signal.aborted && Date.now() - touched >= QUIET_MS && o.quiet();

  async function look(): Promise<void> {
    timer = undefined;
    // Coming back into view goes on.
    if (document.hidden) return;
    if (!calm()) return plan(QUIET_MS);
    const before = step;
    const taken = await o.ask(calm);
    // `soon` may have been called meanwhile.
    if (events.signal.aborted || step !== before || timer !== undefined) return;
    if (!taken) return plan(QUIET_MS);
    step = Math.min(step + 1, STEPS.length);
    if (step < STEPS.length || o.waiting()) plan(STEPS[Math.min(step, STEPS.length - 1)]!);
  }

  const events = new AbortController();
  const on = { signal: events.signal, passive: true };
  for (const name of ACTIVITY) document.addEventListener(name, () => (touched = Date.now()), on);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden && timer === undefined && (step < STEPS.length || o.waiting())) {
        plan(QUIET_MS);
      }
    },
    on,
  );
  inject(DestroyRef).onDestroy(() => {
    events.abort();
    clearTimeout(timer);
  });

  return {
    soon: () => {
      if (events.signal.aborted) return;
      step = 0;
      plan(STEPS[0]!);
    },
  };
}
