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

/** Material's dialogs hold the page by fixing the root element at a negative `top`. */
const LOCKED = 'cdk-global-scrollblock';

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
  private readonly root = document.documentElement;

  /** The canvas position under the lower edge of the sticky heading, in px. */
  readonly top: Signal<number>;
  /** Where that edge is in the window, in px. */
  readonly start: Signal<number>;
  /** The height of the window below that edge. */
  readonly height: Signal<number>;

  constructor(
    private readonly parts: {
      canvas: Signal<ElementRef<HTMLElement> | undefined>;
      /** What sticks above the tiles; its height may change. */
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
      if (this.locked()) return;
      const ours = this.moved !== null && Math.abs(window.scrollY - this.moved) < 1;
      if (ours || this.moving) return;
      this.moved = null;
      this.position.set(this.actual());
      for (const listener of this.listeners) listener();
    };
    const measure = () => {
      const [before, edge] = [untracked(this.under), this.edge()];
      this.under.set(edge);
      this.below.set(Math.max(window.innerHeight - edge, 0));
      // The heading pushes the tiles as it grows or shrinks (a selection bar in its place, a row of
      // conditions under it): the window follows before the next frame, and they stay in place.
      const top = untracked(this.position);
      if (before > 0 && top > 0 && edge !== before) this.follow(Math.max(top + edge - before, 0));
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', measure);
    effect((onCleanup) => {
      const head = parts.head()?.nativeElement;
      measure();
      if (!head || typeof ResizeObserver === 'undefined') return;
      const resize = new ResizeObserver(measure);
      resize.observe(head);
      onCleanup(() => resize.disconnect());
    });
    // The dialog is gone and the page scrolled back to where it was when it opened; this runs
    // before the next frame and before that scroll is reported.
    let locked = this.locked();
    const unlock = new MutationObserver(() => {
      const was = locked;
      locked = this.locked();
      if (!was || locked) return;
      this.follow(untracked(this.position));
      this.moved = window.scrollY;
    });
    unlock.observe(this.root, { attributes: true, attributeFilter: ['class'] });
    // The shell sets its header's height, under which ours sticks, whenever it is measured.
    const shellHeight = () => this.root.style.getPropertyValue('--shell-bar-h');
    let shell = shellHeight();
    const shellResize = new MutationObserver(() => {
      if (shellHeight() === shell) return;
      shell = shellHeight();
      measure();
    });
    shellResize.observe(this.root, { attributes: true, attributeFilter: ['style'] });
    // The browser would hold on to a row of its own choice, and both corrections would add up.
    this.root.style.setProperty('overflow-anchor', 'none');
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', measure);
      unlock.disconnect();
      shellResize.disconnect();
      this.root.style.removeProperty('overflow-anchor');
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
    if (this.locked()) {
      const offset = -parseFloat(this.root.style.top) || 0;
      this.root.style.top = `${-(top <= 0 ? 0 : offset + top - now)}px`;
      return;
    }
    // The very top is the top of the page, with everything above the canvas.
    const delta = top <= 0 ? -window.scrollY : top - now;
    // The event may come at once or in the next frame.
    this.moving = true;
    window.scrollBy({ top: delta, behavior: 'instant' });
    this.moving = false;
    this.moved = window.scrollY;
    this.position.set(this.actual());
  }

  private locked(): boolean {
    return this.root.classList.contains(LOCKED);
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
