import {
  Directive,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import type { Point, Size } from './picture-geometry';

/** A press that moves less than this, in px, is a click or a tap. */
const SLIP = 4;
/** Two taps this close in time (ms) and place (px) are a double one. */
const TAPS_MS = 300;
const TAPS_PX = 30;
/** Presses no further apart than this may make a double click. */
const CLICKS_MS = 500;
/** Rounding aside, the browser has enlarged the page itself. */
const PAGE_ZOOMED = 1.01;
/** How a wheel's px, and those of a pinch on a trackpad, become a factor. */
const WHEEL = 0.0015;
const PINCH = 0.01;
/** The most one event may do: a mouse's step with Ctrl counts as a pinch, and is a large one. */
const MOST = 0.5;
/** A wheel that counts in lines or pages. */
const UNIT = [1, 16, 400];

/** Safari's own event of a pinch: `scale` is counted from its start. */
interface GestureEvent extends Event {
  scale: number;
  clientX: number;
  clientY: number;
}

const between = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * What a mouse, a trackpad and fingers ask of the viewer's stage: to zoom, to move an enlarged
 * photo, to switch between it and the whole one, and to page. Points are in px from the corner of
 * the stage's content, inside its padding. A press inside `[data-own-drag]` is not for the stage.
 */
@Directive({
  selector: '[skStageGestures]',
  host: {
    '[style.touch-action]': 'touchAction()',
    '(pointerdown)': 'press($event)',
    '(pointermove)': 'move($event)',
    '(pointerup)': 'release($event)',
    '(pointercancel)': 'cancel($event)',
    '(wheel)': 'wheel($event)',
    '(dblclick)': 'twice($event)',
    '(gesturestart)': 'pinchStart($event)',
    '(gesturechange)': 'pinch($event)',
  },
})
export class StageGestures {
  /** The stage has a photo, or is about to. */
  readonly photo = input(false);
  /** It is shown, and can be zoomed. */
  readonly zoomable = input(false);
  /** The photo is whole: a drag pages instead of moving it. */
  readonly whole = input(true);
  /** Something else goes on: nothing pages. */
  readonly held = input(false);
  /** The room inside the padding. */
  readonly resized = output<Size>();
  readonly swiped = output<'previous' | 'next'>();
  /** By so many px since the last time. */
  readonly moved = output<Point>();
  /** By a factor, around a point. */
  readonly scaled = output<{ by: number; at: Point }>();
  /** A double click or tap. */
  readonly toggled = output<Point>();

  /**
   * The page was pinched larger, on the timeline or over a video. Then a pinch is the browser's,
   * here too: there may be no other place left on the screen to take it back.
   */
  private readonly pageZoomed = signal((window.visualViewport?.scale ?? 1) > PAGE_ZOOMED);
  /** Pinches are for the photo, from before it has come: the page must not take the early ones. */
  private readonly pinches = computed(() => this.photo() && !this.pageZoomed());
  protected readonly touchAction = computed(() => {
    if (this.pageZoomed()) return 'pan-x pan-y pinch-zoom';
    return this.photo() ? 'none' : 'pan-y pinch-zoom';
  });

  private readonly stage = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** Where the pointers that are down were last. */
  private readonly down = new Map<number, Point>();
  /** Where the gesture began, and whether it may page, as things were then. */
  private start: Point = { x: 0, y: 0 };
  private pages = false;
  private dragging = false;
  /** There were two fingers in this gesture. */
  private pinched = false;
  /** The last press was of a finger: its taps are counted here, not by the browser. */
  private touch = false;
  private lastTap: { at: Point; time: number } | null = null;
  /**
   * The presses in a row, of which this is one, began on a button. It may be gone since (the arrow
   * at the last photo), and the next ones come to the photo, but they are not meant for it.
   */
  private onButton = false;
  private lastPress = 0;
  /** The click that ends a drag is not one. */
  private swallow = false;
  private pinchScale = 1;

  constructor() {
    effect((onCleanup) => {
      const click = (event: Event) => {
        if (!this.swallow) return;
        event.stopPropagation();
        event.preventDefault();
      };
      // On the way down, before what is under the pointer hears of it.
      this.stage.addEventListener('click', click, { capture: true });
      onCleanup(() => this.stage.removeEventListener('click', click, { capture: true }));
      const viewport = window.visualViewport;
      const zoomed = () => this.pageZoomed.set(viewport!.scale > PAGE_ZOOMED);
      viewport?.addEventListener('resize', zoomed);
      onCleanup(() => viewport?.removeEventListener('resize', zoomed));
      if (typeof ResizeObserver === 'undefined') return;
      const resize = new ResizeObserver(([entry]) => {
        const { width, height } = entry!.contentRect;
        this.resized.emit({ width, height });
      });
      resize.observe(this.stage);
      onCleanup(() => resize.disconnect());
    });
  }

  protected press(event: PointerEvent): void {
    const now = Date.now();
    const inRow = now - this.lastPress < CLICKS_MS;
    this.lastPress = now;
    this.onButton = this.control(event) || (inRow && this.onButton);
    // A video has its own controls, and marking a face its own drag.
    if (event.button !== 0 || this.target(event)?.closest('video, [data-own-drag]')) return;
    const touch = event.pointerType === 'touch';
    // The menu of a Mac, which keeps the release to itself; a finger that moves the enlarged page.
    if (touch ? this.pageZoomed() : event.ctrlKey) return;
    if (event.isPrimary) this.down.clear();
    const at = this.at(event);
    if (this.down.size === 0) {
      this.start = at;
      this.pages =
        this.whole() && !this.held() && !document.activeElement?.closest('input, textarea');
      this.dragging = false;
      this.pinched = false;
      this.touch = touch;
    }
    this.down.set(event.pointerId, at);
    if (this.down.size > 1) this.pinched = true;
  }

  protected move(event: PointerEvent): void {
    const from = this.down.get(event.pointerId);
    if (!from) return;
    // Released where the stage did not hear of it.
    if (event.pointerType === 'mouse' && event.buttons === 0) {
      this.down.delete(event.pointerId);
      return;
    }
    const to = this.at(event);
    if (this.down.size > 1) {
      const [a, b] = [...this.down.values()] as [Point, Point];
      this.down.set(event.pointerId, to);
      const [c, d] = [...this.down.values()] as [Point, Point];
      if (this.zoomable()) this.fingers(a, b, c, d);
      return;
    }
    if (!this.dragging) {
      if (!this.pinched && apart(this.start, to) <= SLIP) return;
      this.dragging = true;
      // Not on the press: the click of a button under the pointer would go astray.
      this.stage.setPointerCapture?.(event.pointerId);
    }
    this.down.set(event.pointerId, to);
    if (this.zoomable() && !this.whole()) {
      this.moved.emit({ x: to.x - from.x, y: to.y - from.y });
    }
  }

  protected release(event: PointerEvent): void {
    if (!this.down.delete(event.pointerId) || this.down.size > 0) return;
    if (this.dragging) {
      this.onButton = false;
      this.swallow = true;
      setTimeout(() => (this.swallow = false));
    }
    if (this.pinched) return;
    const at = this.at(event);
    if (this.dragging || apart(this.start, at) > SLIP) this.swipe(at);
    else if (this.touch) this.tap(at, this.control(event));
  }

  protected cancel(event: PointerEvent): void {
    this.down.delete(event.pointerId);
  }

  protected wheel(event: WheelEvent): void {
    if (!this.pinches()) return;
    event.preventDefault();
    if (!this.zoomable()) return;
    const px = -event.deltaY * (UNIT[event.deltaMode] ?? 1) * (event.ctrlKey ? PINCH : WHEEL);
    // Sideways only.
    if (px === 0) return;
    const by = Math.exp(Math.min(Math.max(px, -MOST), MOST));
    this.scaled.emit({ by, at: this.at(event) });
  }

  protected twice(event: MouseEvent): void {
    if (!this.touch) this.toggle(this.at(event), this.control(event));
  }

  protected pinchStart(event: Event): void {
    if (!this.pinches()) return;
    event.preventDefault();
    this.pinchScale = 1;
  }

  /** On a Mac. A phone sends it beside the fingers, which are counted already. */
  protected pinch(event: Event): void {
    if (!this.pinches()) return;
    event.preventDefault();
    const { scale } = event as GestureEvent;
    const by = scale / this.pinchScale;
    this.pinchScale = scale;
    if (this.zoomable() && this.down.size === 0) {
      this.scaled.emit({ by, at: this.at(event as GestureEvent) });
    }
  }

  /** Two fingers, from `a` and `b` to `c` and `d`. */
  private fingers(a: Point, b: Point, c: Point, d: Point): void {
    const [before, after] = [between(a, b), between(c, d)];
    this.moved.emit({ x: after.x - before.x, y: after.y - before.y });
    const was = apart(a, b);
    if (was > 0) this.scaled.emit({ by: apart(c, d) / was, at: after });
  }

  /** Mostly level and over a quarter of the stage: left for next. */
  private swipe(at: Point): void {
    if (!this.pages || !this.whole()) return;
    const [dx, dy] = [at.x - this.start.x, at.y - this.start.y];
    const width = this.stage.getBoundingClientRect().width || window.innerWidth;
    if (Math.abs(dx) <= width / 4 || Math.abs(dx) <= Math.abs(dy)) return;
    this.swiped.emit(dx < 0 ? 'next' : 'previous');
  }

  private tap(at: Point, control: boolean): void {
    const last = this.lastTap;
    const time = Date.now();
    this.lastTap = { at, time };
    if (!last || time - last.time > TAPS_MS || apart(last.at, at) > TAPS_PX) return;
    this.lastTap = null;
    this.toggle(at, control);
  }

  private toggle(at: Point, control: boolean): void {
    if (this.zoomable() && !control && !this.onButton) this.toggled.emit(at);
  }

  private control(event: Event): boolean {
    return !!this.target(event)?.closest('a, button, video');
  }

  private target(event: Event): Element | null {
    return event.target instanceof Element ? event.target : null;
  }

  private at({ clientX, clientY }: { clientX: number; clientY: number }): Point {
    const { left, top } = this.stage.getBoundingClientRect();
    const { paddingLeft, paddingTop } = getComputedStyle(this.stage);
    return {
      x: clientX - left - (parseFloat(paddingLeft) || 0),
      y: clientY - top - (parseFloat(paddingTop) || 0),
    };
  }
}
