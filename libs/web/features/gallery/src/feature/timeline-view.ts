import {
  DestroyRef,
  type ElementRef,
  type Signal,
  afterRenderEffect,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { type TimelineLayout, heldTop } from './timeline-layout';

/**
 * Which part of the timeline's canvas the window shows. When the layout changes above it (a month
 * loads and turns out taller than estimated, the tiles change size), the window moves along in the
 * same frame, so what is on the screen stays. Create it in the page's injection context.
 */
export class TimelineView {
  /**
   * Follows the layout: what was at the top stays there. A change of the layout and the scroll
   * position that goes with it are therefore always seen together.
   */
  private readonly position: ReturnType<typeof linkedSignal<TimelineLayout, number>>;
  private readonly under = signal(0);
  private readonly below = signal(0);
  private readonly listeners: (() => void)[] = [];
  /** Where we scrolled the window ourselves: the event that follows is not the person's. */
  private moved: number | null = null;
  private moving = false;

  /** The canvas position under the lower edge of the sticky heading, in px. */
  readonly top: Signal<number>;
  /** Where that edge is in the window, in px. */
  readonly start: Signal<number>;
  /** The height of the window below that edge. */
  readonly height: Signal<number>;

  constructor(
    private readonly parts: {
      canvas: Signal<ElementRef<HTMLElement> | undefined>;
      /** The page's sticky heading, or the bar in its place. */
      head: Signal<ElementRef<HTMLElement> | undefined>;
      layout: Signal<TimelineLayout>;
    },
  ) {
    this.position = linkedSignal<TimelineLayout, number>({
      source: parts.layout,
      computation: (layout, previous) =>
        previous ? heldTop(previous.source, previous.value, layout) : 0,
    });
    this.top = this.position.asReadonly();
    this.start = this.under.asReadonly();
    this.height = this.below.asReadonly();

    afterRenderEffect(() => this.follow(this.position()));

    const onScroll = () => {
      const ours = this.moved !== null && Math.abs(window.scrollY - this.moved) < 1;
      if (ours || this.moving) return;
      this.moved = null;
      this.position.set(this.actual());
      for (const listener of this.listeners) listener();
    };
    const measure = () => {
      const edge = this.edge();
      this.under.set(edge);
      this.below.set(Math.max(window.innerHeight - edge, 0));
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', measure);
    effect((onCleanup) => {
      const head = parts.head()?.nativeElement;
      const before = untracked(this.under);
      measure();
      // The selection bar is not as tall as the heading it replaces: the tiles stay in place.
      const top = untracked(this.position);
      if (head && before > 0 && top > 0) {
        this.position.set(Math.max(top + untracked(this.under) - before, 0));
      }
      if (!head || typeof ResizeObserver === 'undefined') return;
      const resize = new ResizeObserver(measure);
      resize.observe(head);
      onCleanup(() => resize.disconnect());
    });
    // The browser would hold on to a row of its own choice, and both corrections would add up.
    const root = document.documentElement;
    root.style.setProperty('overflow-anchor', 'none');
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', measure);
      root.style.removeProperty('overflow-anchor');
    });
  }

  /** Goes there at once, or as far as the page goes. */
  scrollTo(top: number): void {
    this.position.set(Math.min(Math.max(top, 0), this.parts.layout().height));
  }

  /** Runs whenever the person scrolls, and never for our own moves. */
  onUserScroll(listener: () => void): void {
    this.listeners.push(listener);
  }

  /** Brings the window to `top`, now that the canvas has its new height. */
  private follow(top: number): void {
    if (!this.parts.canvas()) return;
    const now = this.raw();
    if (Math.abs(top - Math.max(now, 0)) <= 0.5) return;
    // The very top is the top of the page, with everything above the canvas.
    const delta = top <= 0 ? -window.scrollY : top - now;
    // The event may come at once or in the next frame.
    this.moving = true;
    window.scrollBy({ top: delta, behavior: 'instant' });
    this.moving = false;
    this.moved = window.scrollY;
    this.position.set(this.actual());
  }

  private actual(): number {
    return Math.max(this.raw(), 0);
  }

  /** Below 0 while the canvas has not reached the heading yet. */
  private raw(): number {
    const canvas = this.parts.canvas()?.nativeElement;
    return canvas ? this.edge() - canvas.getBoundingClientRect().top : 0;
  }

  /** The lower edge of the heading once it sticks, which is where it is on a scrolled page. */
  private edge(): number {
    const head = this.parts.head()?.nativeElement;
    if (!head) return 0;
    return (parseFloat(getComputedStyle(head).top) || 0) + head.offsetHeight;
  }
}
