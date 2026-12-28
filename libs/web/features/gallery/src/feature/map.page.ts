import {
  ChangeDetectionStrategy,
  Component,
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
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService, AuthService } from '@swarm-keeper/web-core';
import {
  MapApi,
  type MapBounds,
  MapStore,
  filterQuery,
  isCells,
  narrows,
  overlaps,
  withoutPlace,
} from '../data-access';
import {
  type Bounds,
  FilterChips,
  type Level,
  MapCanvas,
  type MapFailure,
  type MapView,
  NothingMatches,
  OFF_THE_MAP,
} from '../ui';
import { MapAddress, parseView } from './map-address';
import { PhotosDrop } from './photos-drop';
import { PhotosFilter } from './photos-filter';
import { PhotosHeading } from './photos-heading';
import { wasSwitched } from './photos-place';

/**
 * `/map`: where the photos and videos were taken, a circle for those near each other. The address
 * holds the position (`view`) and the open place (`place`); `near` asks for the circle around a
 * photo.
 */
@Component({
  selector: 'sk-map-page',
  imports: [
    FilterChips,
    MapCanvas,
    MatButtonModule,
    NothingMatches,
    PhotosHeading,
    RouterLink,
    TranslocoPipe,
  ],
  templateUrl: './map.page.html',
  styleUrl: './map.page.scss',
  providers: [MapStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MapPage {
  protected readonly store = inject(MapStore);
  private readonly api = inject(MapApi);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly lang = inject(AppearanceService).lang;

  protected readonly family = computed(() => this.auth.activeFamily());
  protected readonly filter = new PhotosFilter(signal<Level>('map'));
  protected readonly files = new PhotosDrop();
  protected readonly switched = wasSwitched();
  private readonly address = new MapAddress();
  private readonly params = toSignal(this.route.queryParamMap, { requireSync: true });
  /** The year or month to go back to: the map has none of its own. */
  protected readonly at = computed(() => this.params().get('at'));
  protected readonly noPlace = { ...OFF_THE_MAP, at: null, place: 'none' };

  protected readonly heading = viewChild(PhotosHeading);
  private readonly canvas = viewChild(MapCanvas);
  protected readonly failure = signal<MapFailure | null>(null);

  /** The cells of the open place. */
  protected readonly place = computed(() => {
    const { place } = this.filter.value();
    return place === 'none' ? null : place;
  });
  protected readonly marked = computed(() => {
    const place = this.place();
    if (place === null) return [];
    return this.store
      .circles()
      .flatMap((circle) => (overlaps(circle.place, place) ? [circle.place] : []));
  });

  /** Where the place the page came with is, while no position is known; undefined: not read yet. */
  private readonly placed = signal<MapBounds | null | undefined>(undefined);
  /** Where the map opens; it is not asked for again. */
  protected readonly start = linkedSignal<MapView | Bounds | null, MapView | Bounds | null>({
    source: () => {
      const view = parseView(this.params().get('view'));
      if (view) return view;
      const placed = this.place() === null ? null : this.placed();
      if (placed === undefined || !this.store.loaded()) return null;
      return placed ?? this.store.bounds();
    },
    computation: (now, before) => before?.value ?? now,
  });

  /** By the filter the counts belong to: those of the next one may still be on their way. */
  private readonly nowhere = computed(() => this.store.loaded() && this.store.placed() === 0);
  private readonly narrowed = computed(() => {
    const shown = this.store.shown();
    return shown !== null && narrows(shown);
  });
  protected readonly unmatched = computed(
    () => this.nowhere() && this.store.unplaced() === 0 && this.narrowed(),
  );
  protected readonly unplaced = computed(() => this.nowhere() && this.store.unplaced() > 0);

  constructor() {
    effect(() => {
      const filter = this.filter.value();
      if (this.family()) untracked(() => this.store.apply(filter));
    });
    // Under "No place" the map would be empty.
    effect(() => {
      if (this.filter.value().place === 'none') untracked(() => this.address.set({ place: null }));
    });
    // An empty archive is the timeline's to explain: it has the button to upload.
    effect(() => {
      if (!this.nowhere() || this.store.unplaced() > 0 || this.narrowed()) return;
      void this.router.navigate(['/'], { replaceUrl: true });
    });
    this.openNear();
    this.followSearch();
    if (this.place() !== null && !parseView(this.params().get('view'))) void this.readPlace();
  }

  protected moved({ view, area }: { view: MapView; area: Bounds }): void {
    this.store.look(area, view.zoom);
    // Where it opens is no move of the person's.
    if (this.opened) this.address.moved(view);
    this.opened = true;
  }
  private opened = false;

  /** The button that cleared the filter or the search is gone, and the keyboard's place with it. */
  protected clearNone(): void {
    const searched = this.filter.value().q !== '';
    this.filter.clearAll();
    if (searched) this.heading()?.focusSearch();
    else this.heading()?.focusFilter();
  }

  private async readPlace(): Promise<void> {
    const query = filterQuery(withoutPlace(this.filter.value()), new Date());
    const place = await this.api.place(this.place()!, query).catch(() => null);
    this.placed.set(place?.bounds ?? null);
  }

  /** Opens the circle that holds the cell in `near`, once the circles there are known. */
  private openNear(): void {
    effect(() => {
      const near = this.params().get('near');
      if (near === null || (isCells(near) && !this.store.ready())) return;
      const circle = this.store.circles().find(({ place }) => overlaps(place, near));
      untracked(() => this.address.set({ near: null, ...(circle && { place: circle.place }) }));
    });
  }

  /** Another search moves the map to what it has found; another condition leaves it. */
  private followSearch(): void {
    let q: string | null = null;
    effect(() => {
      const shown = this.store.shown();
      if (!shown) return;
      const before = q;
      q = shown.q;
      if (before === null || before === q) return;
      untracked(() => {
        const bounds = this.store.bounds();
        if (bounds) this.canvas()?.go(bounds);
      });
    });
  }
}
