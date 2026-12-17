import { DestroyRef, ElementRef, inject } from '@angular/core';

/** A press this long on a tile selects it. */
export const LONG_PRESS_MS = 500;

/** A CSS length token in px, read from the document; `fallback` when it is not available. */
export function tokenPx(name: string, fallback: number): number {
  if (typeof document === 'undefined') return fallback;
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export interface TileSelection {
  /** The caller may select tiles at all. */
  canSelect: () => boolean;
  /** Something is selected: a click on a tile toggles it instead of opening the viewer. */
  selecting: () => boolean;
  toggle: (id: string) => void;
}

/**
 * Selecting tiles by long press, and by click while selecting, on a page of tile links
 * (`a[data-test="photo-link"][data-id]`). Create it in a page's injection context.
 */
export class TilePress {
  /** A long press in progress: its timer and where it started. */
  private press: {
    timer: ReturnType<typeof setTimeout>;
    x: number;
    y: number;
    touch: boolean;
  } | null = null;
  /** A long press just selected a tile: the click that ends it does nothing else. */
  private longPressed = false;

  constructor(private readonly selection: TileSelection) {
    // RouterLink ignores preventDefault: while selecting, a tile's click is taken before it
    // reaches the link (capture phase), so it toggles the tile instead of opening the viewer.
    const host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
    const onClick = (event: MouseEvent) => this.click(event);
    host.addEventListener('click', onClick, true);
    inject(DestroyRef).onDestroy(() => {
      host.removeEventListener('click', onClick, true);
      this.cancel();
    });
  }

  start(event: PointerEvent, id: string): void {
    if (!this.selection.canSelect() || (event.button ?? 0) !== 0) return;
    // A long press whose click never came (released off the tile, or eaten by a touch context
    // menu) must not swallow this press's click.
    this.longPressed = false;
    this.cancel();
    this.press = {
      x: event.clientX ?? 0,
      y: event.clientY ?? 0,
      touch: event.pointerType === 'touch',
      timer: setTimeout(() => {
        this.press = null;
        this.longPressed = true;
        this.selection.toggle(id);
      }, LONG_PRESS_MS),
    };
  }

  /** A press that moves is a scroll, not a long press. */
  move(event: PointerEvent): void {
    if (!this.press) return;
    const slop = tokenPx('--space-2', 8);
    if (
      Math.hypot((event.clientX ?? 0) - this.press.x, (event.clientY ?? 0) - this.press.y) > slop
    ) {
      this.cancel();
    }
  }

  cancel(): void {
    if (this.press) clearTimeout(this.press.timer);
    this.press = null;
  }

  /** A touch long press opens no link menu. */
  contextMenu(event: Event): void {
    if (this.longPressed || this.press?.touch) event.preventDefault();
  }

  private click(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    const link = target?.closest('a[data-test="photo-link"]');
    if (!link) return;
    // The check ring handles its own clicks.
    if (target?.closest('[data-test="tile-check"]')) {
      this.longPressed = false;
      return;
    }
    const id = link.getAttribute('data-id');
    if (this.longPressed) {
      this.longPressed = false;
    } else if (this.selection.selecting() && id) {
      this.selection.toggle(id);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
}
