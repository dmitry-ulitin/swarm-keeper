import { DestroyRef, Injectable, inject } from '@angular/core';
import type { CanDeactivateFn } from '@angular/router';

/** A page that may hold unsaved changes. */
export interface MayLeave {
  /** Whether the page may be left: without changes, or once the reader agrees to lose them. */
  mayLeave(): Promise<boolean>;
}

/**
 * The open page with unsaved changes, if any. The route's guard asks it on the way to another
 * page; whatever takes the pages away altogether (another family, signing out) asks it first.
 */
@Injectable({ providedIn: 'root' })
export class UnsavedChanges {
  private page: MayLeave | null = null;
  private leaving = false;

  /** Holds the page until it is destroyed. Call in its injection context. */
  hold(page: MayLeave): void {
    this.page = page;
    inject(DestroyRef).onDestroy(() => {
      if (this.page === page) this.page = null;
    });
  }

  /** Whether the open page may go. */
  async mayLeave(page: MayLeave | null = this.page): Promise<boolean> {
    return this.leaving || !page || page.mayLeave();
  }

  /** Goes away with nobody asked: they have been, or there is nothing left to stay on. */
  async leave<T>(go: () => Promise<T>): Promise<T> {
    this.leaving = true;
    try {
      return await go();
    } finally {
      this.leaving = false;
    }
  }
}

/** Asks before unsaved changes are lost. The page is null once its outlet is gone. */
export const keepUnsaved: CanDeactivateFn<MayLeave | null> = (page) =>
  inject(UnsavedChanges).mayLeave(page);
