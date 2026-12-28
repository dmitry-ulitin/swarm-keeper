import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService, AuthService } from '@swarm-keeper/web-core';
import { map } from 'rxjs';
import { OverviewStore, narrows, nearestPeriod, sameFilter } from '../data-access';
import { FilterChips, NothingMatches, PeriodCard, monthOnly } from '../ui';
import { PhotosDrop } from './photos-drop';
import { PhotosFilter } from './photos-filter';
import { PhotosHeading } from './photos-heading';
import { type HeldPlace, keepPlace, placeReader, wasSwitched } from './photos-place';

/**
 * `/years` and `/months`: the archive as a tile with a cover for every year, or every month under
 * its year. A year leads to its months, a month to its photos on the timeline.
 */
@Component({
  selector: 'sk-overview-page',
  imports: [FilterChips, MatButtonModule, NothingMatches, PeriodCard, PhotosHeading, TranslocoPipe],
  templateUrl: './overview.page.html',
  styleUrl: './overview.page.scss',
  providers: [OverviewStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OverviewPage {
  protected readonly store = inject(OverviewStore);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly lang = inject(AppearanceService).lang;

  protected readonly family = computed(() => this.auth.activeFamily());
  protected readonly level = toSignal(
    inject(ActivatedRoute).paramMap.pipe(
      map((params) => (params.get('level') === 'years' ? 'years' : 'months')),
    ),
    { requireSync: true },
  );
  protected readonly filter = new PhotosFilter(this.level);
  protected readonly files = new PhotosDrop();
  protected readonly switched = wasSwitched();

  private readonly container = viewChild.required<ElementRef<HTMLElement>>('container');
  private readonly head = viewChild<ElementRef<HTMLElement>>('head');
  protected readonly heading = viewChild(PhotosHeading);

  /** Where the level is to open, until it has. */
  private readonly opening = linkedSignal<string, { place: HeldPlace | null } | null>({
    source: this.level,
    computation: (
      (read) => () =>
        untracked(() => ({ place: read() }))
    )(placeReader()),
  });
  /** Where it opened, until the person scrolls: that tile need not be the first on the screen. */
  private readonly asked = signal<string | null>(null);
  /** The first tile on the screen. */
  private readonly seen = signal<string | null>(null);
  /** The year or month to take to another level. */
  protected readonly at = computed(() => this.asked() ?? this.seen());
  /** Where we scrolled the window ourselves: the event that follows is not the person's. */
  private moved: number | null = null;

  private readonly nothing = computed(
    () => this.store.loaded() && !this.store.error() && this.store.years().length === 0,
  );
  /** By the filter the counts belong to: those of the next one may still be on their way. */
  private readonly filtered = computed(() => {
    const shown = this.store.shown();
    return shown !== null && narrows(shown);
  });
  protected readonly unmatched = computed(() => this.nothing() && this.filtered());

  constructor() {
    let applied = this.filter.value();
    if (this.family()) this.store.apply(applied);
    effect(() => {
      const filter = this.filter.value();
      if (filter === applied) return;
      const another = filter.q !== applied.q;
      applied = filter;
      untracked(() => {
        this.asked.set(null);
        // What was looked for is not where the last search left the page.
        if (another) this.toTop();
        if (this.family()) this.store.apply(filter);
      });
    });
    // An empty archive is the timeline's to explain: it has the button to upload.
    effect(() => {
      if (!this.nothing() || this.filtered()) return;
      void this.router.navigate(['/'], { replaceUrl: true });
    });
    keepPlace(() => this.place());
    afterRenderEffect(() => {
      const opening = this.opening();
      this.store.years();
      // Back may change the level and the filter at once: the tiles shown are still the others.
      const shown = this.store.shown();
      const current = shown !== null && sameFilter(shown, this.filter.value());
      if (!this.store.loaded()) return;
      untracked(() => {
        if (opening && current) {
          this.opening.set(null);
          this.open(opening.place);
        }
        this.look();
      });
    });
    this.follow();
  }

  protected nameOf(month: string): string {
    return monthOnly(month, this.lang());
  }

  /** The button that cleared the filter or the search is gone, and the keyboard's place with it. */
  protected clearNone(): void {
    const searched = this.filter.value().q !== '';
    this.filter.clearAll();
    if (searched) this.heading()?.focusSearch();
    else this.heading()?.focusFilter();
  }

  /** The button goes with its note: the keyboard goes on from the filter. */
  protected retryCovers(): void {
    this.store.retryCovers();
    this.heading()?.focusFilter();
  }

  /** Scrolls to the place, or to what is left nearest to it. */
  private open(place: HeldPlace | null): void {
    this.fitHead();
    this.asked.set(null);
    this.show(place);
    this.moved = window.scrollY;
  }

  private toTop(): void {
    window.scrollTo({ top: 0, behavior: 'instant' });
    this.moved = window.scrollY;
  }

  private show(place: HeldPlace | null): void {
    const root = this.container().nativeElement;
    const find = (kind: 'key' | 'year', at: string) => {
      const all = Array.from(root.querySelectorAll<HTMLElement>(`[data-${kind}]`));
      const key = nearestPeriod(
        all.map((element) => element.dataset[kind]!),
        at,
      );
      return { key, element: all.find((element) => element.dataset[kind] === key) };
    };
    if (!place) {
      this.toTop();
      return;
    }
    const { key, element: card } = find('key', place.at);
    if (!card) return;
    if (place.part !== null && key === place.at) {
      const { top, height } = card.getBoundingClientRect();
      window.scrollBy({ top: top + place.part * height - this.edge(), behavior: 'instant' });
      return;
    }
    this.asked.set(key);
    if (this.level() === 'years') card.scrollIntoView({ block: 'start', behavior: 'instant' });
    else if (place.at.length > 4) card.scrollIntoView({ block: 'center', behavior: 'instant' });
    else find('year', place.at).element?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }

  /** The first tile that is not wholly above the screen, and how much of it is. */
  private place(): HeldPlace | null {
    const edge = this.edge();
    for (const card of this.container().nativeElement.querySelectorAll<HTMLElement>('[data-key]')) {
      const { top, bottom, height } = card.getBoundingClientRect();
      if (bottom > edge) return { at: card.dataset['key']!, part: (edge - top) / height };
    }
    return null;
  }

  private look(): void {
    this.seen.set(this.place()?.at ?? null);
  }

  /** The lower edge of the heading once it sticks, in the window. */
  private edge(): number {
    const head = this.head()?.nativeElement;
    return head ? (parseFloat(getComputedStyle(head).top) || 0) + head.offsetHeight : 0;
  }

  /** The heading's height, for the tiles' scroll margin. */
  private fitHead(): void {
    const height = this.head()?.nativeElement.offsetHeight ?? 0;
    this.container().nativeElement.style.setProperty('--head-h', `${height}px`);
  }

  /** Keeps up with the person's scrolling, and with the window's size. */
  private follow(): void {
    let frame = 0;
    const onScroll = () => {
      const ours = this.moved !== null && Math.abs(window.scrollY - this.moved) < 1;
      if (!ours) {
        this.moved = null;
        this.asked.set(null);
      }
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        this.look();
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      cancelAnimationFrame(frame);
    });
    effect((onCleanup) => {
      const head = this.head()?.nativeElement;
      if (!head || typeof ResizeObserver === 'undefined') return;
      const resize = new ResizeObserver(() => this.fitHead());
      resize.observe(head);
      onCleanup(() => resize.disconnect());
    });
  }
}
