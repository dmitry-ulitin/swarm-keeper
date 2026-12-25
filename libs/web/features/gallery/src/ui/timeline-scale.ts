import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { monthName } from './month-name';
import { type ScaleMonth, scaleAt, scaleGeometry, scaleTop } from './scale-geometry';

/** The phone's handle fades this long after the last movement. */
export const HANDLE_MS = 2000;

/**
 * The years and months of the archive along the edge of the timeline: press or drag to go there.
 * On a phone it is a handle that shows while the page moves. For assistive technology it is a
 * slider over months, the newest first.
 */
@Component({
  selector: 'sk-timeline-scale',
  imports: [MatIconModule, TranslocoPipe],
  templateUrl: './timeline-scale.html',
  styleUrl: './timeline-scale.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[style.block-size.px]': 'height()' },
})
export class TimelineScale {
  /** Newest first. */
  readonly months = input.required<readonly ScaleMonth[]>();
  /** The place on the screen: a month and how far into it, 0 to 1. */
  readonly current = input.required<{ index: number; part: number }>();
  /** The height it may take, in px. */
  readonly height = input.required<number>();
  /** The height of a year's label, in px. */
  readonly minYear = input.required<number>();
  /** Show the phone's handle instead of the scale. */
  readonly handle = input(false);
  readonly lang = input('en');
  /** The person asks for this place. */
  readonly jump = output<{ index: number; part: number }>();
  /** A drag begins (true) or ends (false). */
  readonly dragging = output<boolean>();

  private readonly slider = viewChild.required<ElementRef<HTMLElement>>('slider');
  protected readonly geometry = computed(() =>
    scaleGeometry(this.months(), this.height(), this.minYear()),
  );
  protected readonly mark = computed(() => scaleTop(this.geometry(), this.current()));
  private readonly currentMonth = computed(() => this.months()[this.current().index]?.month ?? '');
  protected readonly currentYear = computed(() => this.currentMonth().slice(0, 4));
  protected readonly currentName = computed(() =>
    this.currentMonth() ? monthName(this.currentMonth(), this.lang()) : '',
  );

  /** Where the keys go on from: the last month asked for, until the page has followed. */
  private readonly keyed = linkedSignal(() => this.current().index);

  protected readonly held = signal(false);
  protected readonly focused = signal(false);
  private readonly moving = signal(false);
  protected readonly awake = computed(() => this.moving() || this.held() || this.focused());
  /** Where the pointer is on the scale, while it hovers or drags. */
  private readonly pointed = signal<number | null>(null);
  /** From the handle's place to the finger that took it: the handle must not leap to the finger. */
  private grab = 0;

  protected readonly bubble = computed(() => {
    const y = this.pointed();
    if (y === null) return null;
    const month = this.months()[scaleAt(this.geometry(), y).index];
    if (!month) return null;
    const top = Math.min(Math.max(y, 0), this.height());
    return { ...month, top, name: monthName(month.month, this.lang()) };
  });

  constructor() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stay = () => {
      clearTimeout(timer);
      this.moving.set(true);
      timer = setTimeout(() => this.moving.set(false), HANDLE_MS);
    };
    effect(() => {
      this.mark();
      // Letting go counts as movement too: the handle stays a little longer.
      this.held();
      this.focused();
      untracked(stay);
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(timer));
  }

  protected key(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const at = this.keyed();
    const last = this.months().length - 1;
    const target = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      PageDown: this.yearFrom(at, 1),
      PageUp: this.yearFrom(at, -1),
      Home: 0,
      End: last,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    if (target < 0 || target > last) return;
    this.keyed.set(target);
    this.jump.emit({ index: target, part: 0 });
  }

  /** The first month listed of the next older (1) or newer (-1) year, or -1. */
  private yearFrom(at: number, step: 1 | -1): number {
    const years = this.geometry().years;
    const from = this.months()[at]?.month.slice(0, 4);
    const next = years[years.findIndex((year) => year.year === from) + step];
    if (!next || !from) return -1;
    return this.months().findIndex((month) => month.month.startsWith(`${next.year}-`));
  }

  protected press(event: PointerEvent): void {
    if ((event.button ?? 0) !== 0) return;
    // No text selection, and the focus stays where the keyboard left it.
    event.preventDefault();
    const slider = this.slider().nativeElement;
    slider.setPointerCapture?.(event.pointerId);
    this.grab = this.handle() ? this.yOf(event) - this.mark() : 0;
    this.held.set(true);
    this.dragging.emit(true);
    if (this.handle()) this.pointed.set(this.mark());
    else this.go(event);
  }

  protected move(event: PointerEvent): void {
    if (this.held()) this.go(event);
    else if (!this.handle()) this.pointed.set(this.yOf(event));
  }

  protected release(): void {
    if (!this.held()) return;
    this.held.set(false);
    if (this.handle()) this.pointed.set(null);
    this.dragging.emit(false);
  }

  protected leave(): void {
    if (!this.held()) this.pointed.set(null);
  }

  private go(event: PointerEvent): void {
    const y = this.yOf(event) - this.grab;
    this.pointed.set(y);
    this.jump.emit(scaleAt(this.geometry(), y));
  }

  /** On the host, whose top is the scale's: the handle itself moves. */
  private yOf(event: PointerEvent): number {
    const host = this.slider().nativeElement.parentElement;
    return event.clientY - (host?.getBoundingClientRect().top ?? 0);
  }
}
