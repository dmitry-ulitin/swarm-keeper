import type { CanDeactivateFn } from '@angular/router';

/** A page that may hold unsaved changes. */
export interface MayLeave {
  /** Whether the page may be left: without changes, or once the reader agrees to lose them. */
  mayLeave(): Promise<boolean>;
}

/** Asks before unsaved changes are lost. */
export const keepUnsaved: CanDeactivateFn<MayLeave> = (page) => page.mayLeave();
