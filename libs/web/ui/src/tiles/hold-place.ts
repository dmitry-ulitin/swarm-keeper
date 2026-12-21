import {
  type ElementRef,
  Injector,
  type Signal,
  afterNextRender,
  effect,
  inject,
  untracked,
} from '@angular/core';

/**
 * Keeps the first photo under the page's heading where it is on the screen while the tiles change
 * size, wherever the page is scrolled to. Tiles are found by `data-id`. Call it in an injection
 * context.
 */
export function holdPlace(page: {
  container: Signal<ElementRef<HTMLElement> | undefined>;
  heading: Signal<ElementRef<HTMLElement> | undefined>;
  rowHeight: Signal<number>;
}): void {
  const injector = inject(Injector);
  // A component's effects run before its template is updated: the old rows can still be measured.
  effect(() => {
    page.rowHeight();
    const container = untracked(page.container)?.nativeElement;
    if (!container) return;
    const tiles = () => Array.from(container.querySelectorAll<HTMLElement>('[data-id]'));
    const top = (tile: HTMLElement) => tile.getBoundingClientRect().top;
    const edge = untracked(page.heading)?.nativeElement.getBoundingClientRect().bottom ?? 0;
    const held = tiles().find((tile) => top(tile) >= edge);
    if (!held) return;
    const id = held.getAttribute('data-id');
    const before = top(held);
    // The browser's own anchoring would follow a row, whose photos have changed.
    const root = document.documentElement;
    root.style.setProperty('overflow-anchor', 'none');
    afterNextRender(
      () => {
        const now = tiles().find((tile) => tile.getAttribute('data-id') === id);
        if (now) window.scrollBy({ top: top(now) - before, behavior: 'instant' });
        requestAnimationFrame(() => root.style.removeProperty('overflow-anchor'));
      },
      { injector },
    );
  });
}
