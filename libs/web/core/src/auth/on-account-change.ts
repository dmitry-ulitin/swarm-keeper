import { effect, inject, untracked } from '@angular/core';
import { AuthService } from './auth.service';

/**
 * Runs `reset` when the signed-in person or their active family changes: whatever outlives a
 * page (a store on a route, a queue in root) must not carry one family's data into another.
 * Call it in an injection context.
 */
export function onAccountChange(reset: () => void): void {
  const auth = inject(AuthService);
  let owner: string | null = null;
  effect(() => {
    const key = `${auth.user()?.id ?? ''}|${auth.activeFamily()?.id ?? ''}`;
    if (owner !== null && key !== owner) untracked(reset);
    owner = key;
  });
}
