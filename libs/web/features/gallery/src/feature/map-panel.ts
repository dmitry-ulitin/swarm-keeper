import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  type WritableSignal,
  afterNextRender,
  afterRenderEffect,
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
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService, AuthService } from '@swarm-keeper/web-core';
import { PhotoTile, tokenPx } from '@swarm-keeper/web-ui';
import { type MapPlace, TimelineStore, placeTitle } from '../data-access';
import { type Bounds, MonthHeading } from '../ui';
import {
  type LayoutOptions,
  type TimelineLayout,
  findRow,
  heldTop,
  layoutTimeline,
  visibleBlocks,
} from './timeline-layout';

/** Until the panel is measured (and in tests), rows are laid out for this width. */
const FALLBACK_WIDTH = 320;
/** The same for a month's heading. */
const FALLBACK_HEADING = 84;

/**
 * The photos of the place open on the map, by month, with its name above them. They come from the
 * page's `TimelineStore`, months as they come near in the panel's own scroll; the viewer over the
 * map pages through the same ones.
 */
@Component({
  selector: 'sk-map-panel',
  imports: [MatButtonModule, MatIconModule, MonthHeading, PhotoTile, RouterLink, TranslocoPipe],
  templateUrl: './map-panel.html',
  styleUrl: './map-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MapPanel {
  /** Which place it is: another one starts from its top. */
  readonly cells = input.required<string>();
  /** What it is called; null: not known yet. */
  readonly place = input.required<MapPlace | null>();
  /** The name could not be read. */
  readonly failed = input(false);
  /** It was opened by a press: the keyboard goes on from it. */
  readonly focused = input(false);
  readonly closed = output<void>();
  readonly zoomed = output<Bounds>();
  readonly retried = output<void>();

  protected readonly store = inject(TimelineStore);
  protected readonly personal = inject(AuthService).personal;
  protected readonly lang = inject(AppearanceService).lang;
  protected readonly toTimeline = { view: null, near: null, at: null };

  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>('scroller');
  private readonly head = viewChild.required<ElementRef<HTMLElement>>('head');
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly canvas = viewChild.required<ElementRef<HTMLElement>>('canvas');
  private readonly probe = viewChild.required<ElementRef<HTMLElement>>('probe');

  protected readonly named = computed(() => {
    const place = this.place();
    return place && placeTitle(place, this.lang());
  });
  /** Where to zoom in to: not for a single point. */
  protected readonly area = computed(() => {
    const bounds = this.place()?.bounds;
    if (!bounds || (bounds.west === bounds.east && bounds.south === bounds.north)) return null;
    return bounds;
  });

  protected readonly gap = tokenPx('--space-0', 2);
  /** The Small tile size, whatever is chosen for the pages. */
  private readonly rowHeight = tokenPx('--tile-size-small', 120);
  /** Placeholders are 3:2 tiles. */
  protected readonly placeholder = `${this.rowHeight * 1.5 + this.gap}px ${this.rowHeight + this.gap}px`;
  private readonly width = signal(0);
  private readonly height = signal(0);
  private readonly headingHeight = signal(0);
  protected readonly layout = computed(() =>
    layoutTimeline(this.store.months(), {
      width: this.width() || FALLBACK_WIDTH,
      rowHeight: this.rowHeight,
      gap: this.gap,
      heading: this.headingHeight() || FALLBACK_HEADING,
    } satisfies LayoutOptions),
  );
  /**
   * The canvas position under the title; less than 0 while more than the title is above the
   * photos. When the layout changes, what is on the screen stays there.
   */
  private readonly top: WritableSignal<number> = linkedSignal<TimelineLayout, number>({
    source: this.layout,
    computation: (layout, before) =>
      !before ? 0 : before.value <= 0 ? before.value : heldTop(before.source, before.value, layout),
  });
  /** What is rendered: a screen above and a screen below what is seen. */
  protected readonly blocks = computed(() => {
    const [top, height] = [this.top(), this.height()];
    return visibleBlocks(this.layout(), top - height, top + 2 * height);
  });
  private readonly wanted = computed(
    () => {
      const missing = new Set(
        this.store
          .months()
          .filter(({ status, stale }) => status === 'idle' || (status === 'ready' && stale))
          .map(({ month }) => month),
      );
      return this.blocks().flatMap(({ month }) => (missing.has(month) ? [month] : []));
    },
    { equal: (a, b) => a.length === b.length && a.every((month, i) => month === b[i]) },
  );
  /** The photo whose tile gets the focus once it is there. */
  private toFocus: string | null = null;
  /** The page has gone to the month of the photo looked for already. */
  private gone: string | null = null;

  constructor() {
    effect(() => {
      const months = this.wanted();
      untracked(() => this.store.want(months));
    });
    let shown: string | null = null;
    effect(() => {
      const cells = this.cells();
      if (shown !== null && shown !== cells) {
        const scroller = this.scroller().nativeElement;
        scroller.scrollTop = 0;
        untracked(() => this.scrolled());
      }
      shown = cells;
    });
    effect(() => this.reveal());
    afterRenderEffect(() => {
      const top = this.top();
      this.blocks();
      if (top > 0) this.follow(top);
      this.focusTile();
    });
    afterNextRender(() => {
      this.measure();
      this.scrolled();
      if (this.focused()) this.heading().nativeElement.focus({ preventScroll: true });
      if (typeof ResizeObserver === 'undefined') return;
      const resize = new ResizeObserver(() => this.measure());
      for (const part of [this.scroller, this.canvas, this.probe]) {
        resize.observe(part().nativeElement);
      }
      destroyRef.onDestroy(() => resize.disconnect());
    });
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => this.store.want([]));
  }

  protected scrolled(): void {
    const top = this.scroller().nativeElement.scrollTop - this.start();
    if (Math.abs(top - untracked(this.top)) >= 1) this.top.set(top);
  }

  private measure(): void {
    this.width.set(this.canvas().nativeElement.clientWidth);
    this.height.set(this.scroller().nativeElement.clientHeight);
    this.headingHeight.set(this.probe().nativeElement.offsetHeight);
  }

  /** How far the panel scrolls until the photos reach the title. */
  private start(): number {
    return this.canvas().nativeElement.offsetTop - this.head().nativeElement.offsetHeight;
  }

  private follow(top: number): void {
    const scroller = this.scroller().nativeElement;
    const to = this.start() + top;
    if (Math.abs(scroller.scrollTop - to) >= 1) scroller.scrollTop = to;
  }

  /** Brings the photo the viewer showed last to the screen, reading its month first if need be. */
  private reveal(): void {
    const target = this.store.revealing();
    if (!target || !this.store.loaded()) return;
    const layout = this.layout();
    const row = findRow(layout, target.id);
    const month = this.store.months().find(({ month }) => month === target.month);
    untracked(() => {
      const [top, height] = [this.top(), this.height()];
      if (row) {
        const seen = row.top >= top && row.top + row.height <= top + height;
        if (!seen) this.top.set(Math.max(row.top + row.height / 2 - height / 2, 1));
        this.toFocus = target.id;
        this.gone = null;
        this.store.revealed();
      } else if (
        !month ||
        month.status === 'failed' ||
        (month.status === 'ready' && !month.stale)
      ) {
        this.gone = null;
        this.store.revealed();
      } else if (this.gone !== target.id) {
        this.gone = target.id;
        const block = layout.blocks.find((other) => other.month === month.month);
        this.top.set(Math.max(block?.top ?? 0, 1));
      }
    });
  }

  private focusTile(): void {
    if (this.toFocus === null) return;
    const tile = this.canvas().nativeElement.querySelector<HTMLElement>(
      `[data-id="${this.toFocus}"]`,
    );
    if (!tile) return;
    this.toFocus = null;
    tile.focus({ preventScroll: true });
  }
}
