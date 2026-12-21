import { type ElementRef, type Signal, effect } from '@angular/core';

/** The next page is asked for this far before the end of what is loaded comes into view. */
const MARGIN = '800px';

/**
 * Loads the next page while the end of a list (`sentinel`, shown only when there is more) is near
 * the screen. The browser reports only changes, and on a wide screen a whole page of small tiles
 * may leave the end in view: so the end is watched anew each time `items` change. A failed load
 * changes no items and is not repeated by itself. Call it in an injection context.
 * On a component (a Material button) the sentinel must be queried with `read: ElementRef`.
 */
export function loadNearEnd(list: {
  sentinel: Signal<ElementRef<HTMLElement> | undefined>;
  items: Signal<readonly unknown[]>;
  loadMore: () => unknown;
}): void {
  effect((onCleanup) => {
    list.items();
    const el = list.sentinel()?.nativeElement;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const near = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) list.loadMore();
      },
      { rootMargin: MARGIN },
    );
    near.observe(el);
    onCleanup(() => near.disconnect());
  });
}
