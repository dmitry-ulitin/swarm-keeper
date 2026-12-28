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
import { ActivatedRoute, NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService, AuthService } from '@swarm-keeper/web-core';
import { filter, map, startWith } from 'rxjs';
import {
  MapApi,
  type MapPlace,
  MapStore,
  TimelineStore,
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
  type MapCircle,
  type MapFailure,
  type MapView,
  NothingMatches,
  OFF_THE_MAP,
} from '../ui';
import { MapAddress, parseView } from './map-address';
import { MapPanel } from './map-panel';
import { PhotosDrop } from './photos-drop';
import { PhotosFilter } from './photos-filter';
import { PhotosHeading } from './photos-heading';
import { pathOf, wasSwitched } from './photos-place';

/** Whether a circle is on this part of the map. */
function within({ latitude, longitude }: MapCircle, { west, south, east, north }: Bounds): boolean {
  const around = longitude - 360 * Math.floor((longitude - west) / 360);
  return latitude >= south && latitude <= north && around <= (east < west ? east + 360 : east);
}

/**
 * `/map`: where the photos and videos were taken, a circle for those near each other. The address
 * holds the position (`view`) and the open place (`place`); `near` asks for the circle around a
 * photo. The photos of the open place are beside the map, in a `TimelineStore` of the page, over
 * which the viewer (`/map/photos/:id`) works as it does over the timeline.
 */
@Component({
  selector: 'sk-map-page',
  imports: [
    FilterChips,
    MapCanvas,
    MapPanel,
    MatButtonModule,
    NothingMatches,
    PhotosHeading,
    RouterLink,
    RouterOutlet,
    TranslocoPipe,
  ],
  templateUrl: './map.page.html',
  styleUrl: './map.page.scss',
  providers: [MapStore, TimelineStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'escape($event)' },
})
export class MapPage {
  protected readonly store = inject(MapStore);
  private readonly photos = inject(TimelineStore);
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
  protected readonly canvas = viewChild(MapCanvas);
  protected readonly failure = signal<MapFailure | null>(null);

  /** A photo is open over the map. */
  private readonly covered = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      startWith(null),
      map(() => pathOf(this.router.url) !== '/map'),
    ),
    { requireSync: true },
  );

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

  /** What the open place is called, how many are there and where, as last read. */
  protected readonly info = signal<{ cells: string; place: MapPlace } | null>(null);
  protected readonly infoFailed = signal(false);
  private infoTurn = 0;
  /** The place was opened by a press of a circle here, and not by the address. */
  protected pressed = false;
  /** The circle just pressed: the panel makes the map smaller, and must not push it out. */
  private kept: MapCircle | null = null;
  /** On the way to a photo's place: the circles known are still those of where the map was. */
  private readonly travelling = signal(false);
  private opened = false;
  /** Where the map opens; it is not asked for again. */
  protected readonly start = linkedSignal<MapView | Bounds | null, MapView | Bounds | null>({
    source: () => {
      const view = parseView(this.params().get('view'));
      if (view) return view;
      const naming = this.place() !== null && !this.info() && !this.infoFailed();
      if (naming || !this.store.loaded()) return null;
      return this.info()?.place.bounds ?? this.store.bounds();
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
    this.showPlace();
  }

  protected moved({ view, area }: { view: MapView; area: Bounds }): void {
    this.travelling.set(false);
    this.store.look(area, view.zoom);
    // Where it opens is no move of the person's.
    if (this.opened) this.address.moved(view);
    this.opened = true;
    const kept = this.kept;
    this.kept = null;
    if (kept && !within(kept, area)) {
      this.canvas()?.go({ ...view, latitude: kept.latitude, longitude: kept.longitude });
    }
  }

  protected open(circle: MapCircle): void {
    // The panel is there already, or the map becomes smaller.
    if (this.place() === null) {
      this.pressed = true;
      this.kept = circle;
    }
    this.address.set({ place: circle.place });
  }

  protected close(refocus: boolean): void {
    if (this.place() === null) return;
    if (refocus) this.canvas()?.focus(this.marked()[0]);
    this.pressed = false;
    this.kept = null;
    this.address.set({ place: null });
  }

  /** Unless it is meant for a photo over the map, a field, a menu or a dialog. */
  protected escape(event: Event): void {
    if (event.defaultPrevented || pathOf(this.router.url) !== '/map') return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, [role="menu"], [role="dialog"], .cdk-overlay-container'))
      return;
    this.close(true);
  }

  /** The button that cleared the filter or the search is gone, and the keyboard's place with it. */
  protected clearNone(): void {
    const searched = this.filter.value().q !== '';
    this.filter.clearAll();
    if (searched) this.heading()?.focusSearch();
    else this.heading()?.focusFilter();
  }

  /** Reads what the open place is. */
  protected async readInfo(): Promise<void> {
    const mine = ++this.infoTurn;
    const cells = this.place();
    this.infoFailed.set(false);
    if (cells === null) {
      this.info.set(null);
      return;
    }
    const query = filterQuery(withoutPlace(this.filter.value()), new Date());
    const place = await this.api.place(cells, query).catch(() => null);
    if (mine !== this.infoTurn) return;
    if (place) this.info.set({ cells, place });
    else this.infoFailed.set(true);
  }

  /** The panel follows the place, the search and the filter, and what happens to its photos. */
  private showPlace(): void {
    let applied = false;
    effect(() => {
      const filter = this.filter.value();
      if (!this.family()) return;
      untracked(() => {
        void this.readInfo();
        if (this.place() === null) return;
        applied = true;
        this.photos.apply(filter);
      });
    });
    // What happens to photos may take them out of the place or bring them into it.
    effect(() => {
      if (this.store.changes() === 0) return;
      untracked(() => {
        void this.readInfo();
        // Also behind a closed panel: the same place may be opened again.
        if (applied) void this.photos.refreshSummary();
      });
    });
    // A photo open over the map stays, whatever becomes of it: its place closes after it.
    effect(() => {
      const info = this.info();
      if (info?.cells !== this.place() || info?.place.count !== 0 || this.covered()) return;
      untracked(() => this.close(false));
    });
  }

  /** Opens the circle that holds the cell in `near`, once the circles there are known. */
  private openNear(): void {
    // From a photo over the map: the page is there already, and goes to the place.
    let sought: string | null = null;
    effect(() => {
      const [near, view] = [this.params().get('near'), parseView(this.params().get('view'))];
      const again = near === null || near === sought;
      sought = near;
      if (again || !view || !untracked(this.canvas) || !this.opened) return;
      untracked(() => {
        this.travelling.set(true);
        this.canvas()?.go(view);
      });
    });
    effect(() => {
      const near = this.params().get('near');
      if (near === null || this.travelling()) return;
      if (isCells(near) && !this.store.ready()) return;
      const circle = this.store.circles().find(({ place }) => overlaps(place, near));
      untracked(() => this.address.set({ near: null, ...(circle && { place: circle.place }) }));
    });
  }

  /**
   * Another search moves the map to what it has found; another condition leaves it, and so does
   * the way to a photo's place, which drops the search.
   */
  private followSearch(): void {
    let q: string | null = null;
    effect(() => {
      const shown = this.store.shown();
      if (!shown) return;
      const before = q;
      q = shown.q;
      if (before === null || before === q) return;
      untracked(() => {
        if (this.travelling() || this.params().has('near')) return;
        const bounds = this.store.bounds();
        if (bounds) this.canvas()?.go(bounds);
      });
    });
  }
}
