import {
  type ElementRef,
  Injector,
  type Signal,
  afterNextRender,
  effect,
  inject,
  untracked,
} from '@angular/core';

type Part = Signal<ElementRef<HTMLElement> | undefined>;

const OVERLAY = '.cdk-overlay-container';

/**
 * Keeps the keyboard's place when a page's selection bar comes, changes or goes, taking the button
 * with the focus along: the focus moves to the bar's first button, or to the photos when the bar is
 * gone. A mouse or a finger loses nothing, so for them nothing moves. Call it in an injection
 * context.
 */
export function keepBarFocus(page: {
  /** Whatever the bar's looks follow. */
  state: () => unknown;
  /** The page's heading, which the bar covers. */
  heading?: Part;
  bar: Part;
  /** Hands the focus to a photo (`TileKeys`). */
  canvas: Part;
}): void {
  const injector = inject(Injector);
  // A component's effects run before its template is updated: the old button still has the focus.
  effect(() => {
    page.state();
    untracked(() => {
      const active = document.activeElement;
      const inside = [page.heading?.(), page.bar()].some((part) =>
        part?.nativeElement.contains(active),
      );
      // A menu of the bar or the heading may still be closing.
      if (!active || !(inside || active.closest(OVERLAY))) return;
      if (!active.matches(':focus-visible')) return;
      afterNextRender(
        () => {
          const now = document.activeElement;
          // The browser takes the focus from a heading hidden under the bar only in the next frame.
          const lost =
            !now || now === document.body || getComputedStyle(now).visibility === 'hidden';
          if (!lost && !now.closest(OVERLAY)) return;
          const button = page.bar()?.nativeElement.querySelector<HTMLElement>('button');
          (button ?? page.canvas()?.nativeElement)?.focus({ preventScroll: true });
        },
        { injector },
      );
    });
  });
}
