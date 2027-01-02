import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  type Signal,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import { AppearanceService, AuthService, DownloadHub, type Gathered } from '@swarm-keeper/web-core';
import { type HoldingAlbum, MapApi, TimelineStore, narrows, nearestPeriod } from '../data-access';
import {
  ActionSnackBar,
  PhotoTile,
  TileSizeService,
  TileSizeSwitch,
  type Arrow,
  type GroupState,
  type KeyRows,
  TileKeys,
  groupState,
  keepBarFocus,
  pageKey,
  tokenPx,
} from '@swarm-keeper/web-ui';
import {
  ConfirmTrashDialog,
  type ConfirmTrashData,
  FilterChips,
  type Level,
  MonthHeading,
  NothingMatches,
  SelectionBar,
  TimelineScale,
} from '../ui';
import { AddToAlbum } from './add-to-album';
import { FavoriteStar } from './favorite-star';
import { HidePhotos } from './hide-photos';
import { PhotoPlacing } from './photo-placing';
import { PhotoTagging } from './photo-tagging';
import { PhotosDrop } from './photos-drop';
import { PhotosFilter } from './photos-filter';
import { PhotosHeading } from './photos-heading';
import { type HeldPlace, keepPlace, openingPlace, wasSwitched } from './photos-place';
import { TilePress } from './tile-press';
import {
  type LayoutOptions,
  type Place,
  type TimelineLayout,
  estimateHeight,
  findRow,
  layoutTimeline,
  placeAt,
  topOf,
  visibleBlocks,
  type MonthBlock,
  type PlacedRow,
} from './timeline-layout';
import { TimelineView } from './timeline-view';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.trash.moved, gallery.trash.undo, gallery.trash.failed)
 * t(gallery.trash.restoreFailed, gallery.visibility.shared, gallery.visibility.hidden)
 * t(gallery.visibility.failed, gallery.selection.failed)
 * t(gallery.documents.moved, gallery.documents.open, gallery.documents.failed, gallery.documents.undoFailed)
 * t(gallery.documents.joined, gallery.documents.joinFailed, gallery.documents.notReady, gallery.documents.tooMany)
 */

export { LONG_PRESS_MS } from './tile-press';
/** The trash snack-bar, with its Undo, stays this long. */
const UNDO_MS = 8000;
/** The most pages a document has (as the API). */
const MAX_PAGES = 100;

/** Until the container is measured (and in tests), rows are laid out for this width. */
const FALLBACK_WIDTH = 960;
/** The same for a month's heading. */
const FALLBACK_HEADING = 84;
/** Moving along the scale loads what is under it once it rests this long. */
const REST_MS = 150;
/** The scale is a handle in windows up to this width. */
const PHONE = '(max-width: 37.5em)';
/** On the root element while the scale stands in for the browser's scrollbar (styles.scss). */
const OWN_SCROLL = 'sk-own-scroll';

/**
 * `/`: the family's photos and videos by month, in justified rows; drop files to upload. The whole
 * archive has its place on one tall canvas; only what is near the screen is loaded and rendered.
 * A tile opens the viewer (`/photos/:id`) in the outlet, over the timeline.
 */
@Component({
  selector: 'sk-timeline-page',
  imports: [
    FilterChips,
    MatButtonModule,
    MatIconModule,
    MonthHeading,
    NothingMatches,
    PhotoTile,
    PhotosHeading,
    RouterLink,
    RouterOutlet,
    SelectionBar,
    TileSizeSwitch,
    TimelineScale,
    TranslocoPipe,
  ],
  templateUrl: './timeline.page.html',
  // The store lives and dies with the page: its timers stop when the page goes, and a later
  // visit (another account after sign-out) never sees the previous items.
  providers: [TimelineStore],
  styleUrl: './timeline.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'key($event)' },
})
export class TimelinePage {
  protected readonly store = inject(TimelineStore);
  private readonly auth = inject(AuthService);
  private readonly downloads = inject(DownloadHub);
  private readonly appearance = inject(AppearanceService);
  private readonly snackBar = inject(MatSnackBar);
  private readonly actions = inject(ActionSnackBar);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);
  private readonly addToAlbum = inject(AddToAlbum);
  private readonly favorites = inject(FavoriteStar);
  private readonly tagging = inject(PhotoTagging);
  private readonly placing = inject(PhotoPlacing);
  private readonly hider = inject(HidePhotos);
  private readonly map = inject(MapApi);

  protected readonly lang = this.appearance.lang;
  protected readonly family = computed(() => this.auth.activeFamily());
  /** Nobody else is in the family: nothing here speaks of private and family. */
  protected readonly personal = this.auth.personal;
  protected readonly canUpload = computed(() => this.auth.permissions().includes('asset:create'));
  /**
   * Tags and Place for the selection: whoever may upload describes what the family sees, and
   * everyone their own, a viewer too.
   */
  protected readonly canDescribe = computed(
    () => this.canUpload() || this.store.selectionVisibility().canChange,
  );
  /** Tiles can be selected by whoever sees them: viewers too, to download them. */
  protected readonly canSelect = computed(() => this.auth.permissions().includes('asset:read'));
  protected readonly selecting = computed(
    () => this.store.selectedCount() > 0 || this.store.gathering(),
  );
  protected readonly canAddToAlbum = computed(() =>
    this.auth.permissions().includes('album:create'),
  );

  protected readonly filter = new PhotosFilter(signal<Level>('all'));
  protected readonly files = new PhotosDrop();

  protected readonly press = new TilePress({
    canSelect: () => this.canSelect(),
    selecting: () => this.selecting(),
    toggle: (id) => this.store.toggle(id),
    selectTo: (id) => void this.gathered(this.store.selectTo(id)),
  });

  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly canvas = viewChild<ElementRef<HTMLElement>>('canvas');
  private readonly head = viewChild<ElementRef<HTMLElement>>('head');
  protected readonly heading = viewChild(PhotosHeading);
  private readonly bar = viewChild(SelectionBar, { read: ElementRef<HTMLElement> });
  /** As tall as a month's heading, which follows the size mode. */
  private readonly probe = viewChild<ElementRef<HTMLElement>>('probe');
  /** The full width for tiles, and how far from the window's right edge it ends. */
  private readonly width = signal(0);
  private readonly edge = signal(0);
  /** The same width beside the browser's scrollbar, also while the scale stands in for it. */
  private readonly narrow = signal(0);
  private readonly headingHeight = signal(0);
  private readonly rowHeight = inject(TileSizeService).rowHeight;
  private readonly gap = tokenPx('--space-0', 2);
  protected readonly gapPx = this.gap;
  protected readonly phone = signal(false);
  /** The width of the scale with its distance to the tiles, and the height of a year on it. */
  private readonly scaleSpace = signal(0);
  protected readonly yearHeight = signal(16);
  /**
   * Free above and below the scale: unscrolled, the page's heading reaches a little lower, and
   * the phone's handle stands out by half its height.
   */
  protected readonly scaleGap = computed(
    () => tokenPx('--space-4', 16) + (this.phone() ? tokenPx('--space-12', 48) / 2 : 0),
  );

  /** Sizes at the full width: the scale's own place must not decide whether it shows. */
  private readonly full = computed<LayoutOptions>(() => ({
    width: this.width() || FALLBACK_WIDTH,
    rowHeight: this.rowHeight(),
    gap: this.gap,
    heading: this.headingHeight() || FALLBACK_HEADING,
  }));

  protected readonly layout: Signal<TimelineLayout> = computed(() =>
    layoutTimeline(this.store.months(), {
      ...this.full(),
      width: this.full().width - this.inset(),
    }),
  );
  protected readonly view: TimelineView = new TimelineView({
    canvas: this.canvas,
    head: this.head,
    layout: this.layout,
  });

  /** The archive has several months and is over two screens long: worth a scale. */
  protected readonly scaled = computed(() => {
    const months = this.store.months();
    if (months.length < 2) return false;
    // Hiding the scrollbar widens the page: that must not decide whether the scale shows.
    const full = { ...this.full(), width: this.narrow() || FALLBACK_WIDTH };
    const height = months.reduce(
      (sum, month) =>
        sum + full.heading + estimateHeight(month.ratio, month.photos + month.videos, full),
      0,
    );
    return height > 2 * (this.view.start() + this.view.height());
  });
  /** What the scale takes from the tiles; the phone's handle floats over them. */
  protected readonly inset = computed(() =>
    this.scaled() && !this.phone() ? Math.max(this.scaleSpace() - this.edge(), 0) : 0,
  );
  /**
   * Where the scale was asked to go, until the person scrolls: the last months may be too short
   * to reach the top of the screen, and what is above them may still grow.
   */
  private readonly asked = signal<{ month: string; part: number } | null>(null);
  /**
   * The page has opened at a place and nobody has scrolled yet. The buttons that come with the
   * photos make the heading taller: the place stays under it, or its name would hide there.
   */
  private readonly opened = signal(false);
  private readonly askedPlace = computed<Place | null>(() => {
    const asked = this.asked();
    const index = this.layout().blocks.findIndex((block) => block.month === asked?.month);
    return asked && index !== -1 ? { index, part: asked.part } : null;
  });
  protected readonly current = computed<Place>(() => {
    const asked = this.askedPlace();
    if (asked) return asked;
    const [layout, top] = [this.layout(), this.view.top()];
    // At the very bottom it is the oldest month, wherever that is on the screen.
    if (top > 0 && top + this.view.height() >= layout.height - 1) {
      return { index: layout.blocks.length - 1, part: 1 };
    }
    return placeAt(layout, top);
  });
  protected readonly currentMonth = computed(
    () => this.layout().blocks[this.current().index]?.month ?? null,
  );
  /** The switch of the levels was pressed to get here; a selection takes the keyboard on. */
  protected readonly switched = signal(wasSwitched());
  /** Where the page opens, if not at the top; known months are needed to go there. */
  private opening = openingPlace();
  /** The person is moving along the scale, or the page is not where it opens yet: nothing loads. */
  private readonly passing = signal(this.opening !== null);
  private rest: ReturnType<typeof setTimeout> | undefined;
  /** The photo being revealed, and whether the page has gone to its month already. */
  private sought: { id: string; month: string } | null = null;
  private gone = false;

  protected readonly keys: TileKeys = new TileKeys({
    canvas: this.canvas,
    rows: computed<KeyRows>(() =>
      this.layout().blocks.flatMap((block) => {
        const rows = block.rows.map((row) => ({
          tiles: row.tiles.map((tile) => ({ id: tile.item.id, width: tile.width })),
        }));
        return block.rest ? [...rows, null] : rows;
      }),
    ),
    gap: this.gap,
    canSelect: () => this.canSelect(),
    toggle: (id) => this.store.toggle(id),
    stretch: (from, to, fresh) => this.store.stretch(from, to, fresh),
    open: (id) =>
      void this.router.navigate(['/photos', id], {
        state: { fromTimeline: true },
        queryParamsHandling: 'preserve',
      }),
    star: (id) => {
      if (!this.selecting()) this.star(id);
    },
    edge: () => this.view.start(),
    show: (id) => this.show(id),
    more: (arrow) => this.goOn(arrow),
  });
  /** The photo whose tile holds the focus: its row stays, or the keyboard would lose its place. */
  private readonly focused = computed(() => (this.keys.inside() ? this.keys.current() : null));
  /** The month of the tile with the focus: its ring is the tab stop before the tile. */
  protected readonly focusedMonth = computed(() => {
    const id = this.focused();
    if (id === null) return null;
    const holds = (row: PlacedRow) => row.tiles.some((tile) => tile.item.id === id);
    return this.blocks().find((block) => block.rows.some(holds))?.month ?? null;
  });
  /** The viewer over the timeline. */
  private readonly outlet = viewChild(RouterOutlet);
  /** What is rendered: a screen above and a screen below what is seen. */
  protected readonly blocks = computed(() => {
    const [top, height] = [this.view.top(), this.view.height()];
    return visibleBlocks(this.layout(), top - height, top + 2 * height, this.focused());
  });
  /** Rendered months with something to read, those on the screen first. */
  private readonly wanted = computed(
    () => {
      if (this.passing()) return [];
      const [top, bottom] = [this.view.top(), this.view.top() + this.view.height()];
      const missing = new Set(
        this.store
          .months()
          .filter((month) => month.status === 'idle' || (month.status === 'ready' && month.stale))
          .map((month) => month.month),
      );
      const near = this.blocks().filter((block) => missing.has(block.month));
      const seen = near.filter((block) => block.top < bottom && block.top + block.height > top);
      return [...new Set([...seen, ...near])].map((block) => block.month);
    },
    { equal: (a, b) => a.length === b.length && a.every((month, i) => month === b[i]) },
  );
  /** Placeholders are 3:2 tiles of the chosen size. */
  protected readonly placeholder = computed(
    () => `${this.rowHeight() * 1.5 + this.gap}px ${this.rowHeight() + this.gap}px`,
  );

  /** The filter or the search may leave something out. */
  private readonly narrowed = computed(() => narrows(this.filter.value()));
  /** There is nothing to show: no photos yet, or none that match the filter. */
  private readonly nothing = computed(
    () => this.store.loaded() && !this.store.error() && this.store.months().length === 0,
  );
  protected readonly empty = computed(() => this.nothing() && !this.narrowed());
  protected readonly unmatched = computed(() => this.nothing() && this.narrowed());
  /** Not for an empty archive. Once there it stays while photos are read: its panel may be open. */
  protected readonly filterable = linkedSignal<{ some: boolean; empty: boolean }, boolean>({
    source: () => ({
      some: this.store.months().length > 0 || this.narrowed(),
      empty: this.empty(),
    }),
    computation: ({ some, empty }, previous) => some || (!empty && previous?.value === true),
  });
  /** Something has a place, as far as was asked. */
  private readonly mapped = signal(false);
  /**
   * Years, Months and the map are worth going to: the archive, not what the filter leaves of it,
   * has several months, or something in it has a place. Nobody knows while there has always been a filter: rather a switch too many.
   */
  protected readonly switchable = computed(() => this.levels().several || this.mapped());
  private readonly levels = linkedSignal<
    { months: number; loaded: boolean; filtered: boolean; empty: boolean },
    { several: boolean; known: boolean }
  >({
    source: () => ({
      months: this.store.months().length,
      loaded: this.store.loaded(),
      filtered: this.narrowed(),
      empty: this.empty(),
    }),
    computation: ({ months, loaded, filtered, empty }, previous) => {
      const before = previous?.value ?? { several: false, known: false };
      if (filtered) return before.known ? before : { several: true, known: false };
      if (empty) return { several: false, known: true };
      // Just after the filter is cleared the months are still those it left.
      return loaded ? { several: before.several || months > 1, known: true } : before;
    },
  });

  constructor() {
    // At once: the viewer opened from a link asks for its neighbours by the same filter.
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
        if (another) this.view.scrollTo(0);
        if (this.family()) this.store.apply(filter);
      });
    });
    effect(() => {
      const months = this.wanted();
      untracked(() => this.store.want(months));
    });
    this.view.onUserScroll(() => {
      this.asked.set(null);
      this.opened.set(false);
      this.store.revealed();
    });
    effect(() => {
      if (!this.store.loaded() || !this.opening) return;
      const place = this.opening;
      this.opening = null;
      untracked(() => this.openAt(place));
    });
    keepPlace(() => {
      const at = this.currentMonth();
      return at === null ? null : { at, part: this.current().part };
    });
    effect(() => {
      if (!this.selecting()) return;
      this.switched.set(false);
      this.opened.set(false);
    });
    effect(() => this.reveal());
    this.askForMap();
    keepBarFocus({
      state: () => [this.selecting(), this.store.gathering()],
      bar: this.bar,
      canvas: this.canvas,
    });
    // The page ended before the asked place: try again whenever the layout changes.
    let short = false;
    effect(() => {
      this.view.start();
      const place = untracked(this.askedPlace);
      if (!place || !untracked(this.opened)) return;
      untracked(() => this.view.scrollTo(topOf(this.layout(), place)));
    });
    effect(() => {
      const layout = this.layout();
      const place = untracked(this.askedPlace);
      if (short && place) untracked(() => this.view.scrollTo(topOf(layout, place)));
    });
    afterRenderEffect(() => {
      const place = this.askedPlace();
      short = place !== null && topOf(this.layout(), place) - this.view.top() > 1;
    });
    const destroyRef = inject(DestroyRef);
    const root = document.documentElement.classList;
    effect(() => root.toggle(OWN_SCROLL, this.scaled()));
    destroyRef.onDestroy(() => {
      root.remove(OWN_SCROLL);
      clearTimeout(this.rest);
    });
    const phone = typeof matchMedia === 'function' ? matchMedia(PHONE) : null;
    if (phone) {
      const follow = () => this.phone.set(phone.matches);
      follow();
      phone.addEventListener('change', follow);
      destroyRef.onDestroy(() => phone.removeEventListener('change', follow));
    }
    afterNextRender(() => {
      const container = this.container()?.nativeElement;
      const probe = this.probe()?.nativeElement;
      if (!container || typeof ResizeObserver === 'undefined') return;
      let scrollbar = 0;
      const resize = new ResizeObserver(() => {
        const own = root.contains(OWN_SCROLL);
        if (!own) scrollbar = window.innerWidth - document.documentElement.clientWidth;
        this.width.set(container.clientWidth);
        this.narrow.set(container.clientWidth - (own ? scrollbar : 0));
        this.edge.set(window.innerWidth - container.getBoundingClientRect().right);
        this.scaleSpace.set(tokenPx('--fa-timeline-scale', 56) + tokenPx('--space-2', 8));
        this.yearHeight.set(tokenPx('--fa-lh-caption', 16));
        this.headingHeight.set(probe?.offsetHeight ?? 0);
      });
      resize.observe(container);
      if (probe) resize.observe(probe);
      destroyRef.onDestroy(() => resize.disconnect());
    });
  }

  /** The button that cleared the filter or the search is gone, and the keyboard's place with it. */
  protected clearNone(): void {
    const searched = this.filter.value().q !== '';
    this.filter.clearAll();
    if (searched) this.heading()?.focusSearch();
    else this.heading()?.focusFilter();
  }

  /** In an archive of one month only a place makes the other levels worth it: asks once. */
  private askForMap(): void {
    let asked = false;
    effect(() => {
      const { several, known } = this.levels();
      if (asked || several || !known || this.narrowed() || !this.store.months().length) return;
      asked = true;
      void this.map.summary().then(
        ({ placed }) => this.mapped.set(placed > 0),
        () => undefined,
      );
    });
  }

  /** Brings the photo the viewer showed last to the screen, loading its month first if need be. */
  private reveal(): void {
    const target = this.store.revealing();
    if (target !== this.sought) this.gone = false;
    this.sought = target;
    if (!target || !this.store.loaded()) return;
    const layout = this.layout();
    const month = this.store.months().find((other) => other.month === target.month);
    const row = findRow(layout, target.id);
    untracked(() => {
      if (row) {
        const [top, height] = [this.view.top(), this.view.height()];
        if (row.top < top || row.top + row.height > top + height) {
          this.goTo(row.top + row.height / 2 - height / 2);
        }
        this.keys.focus(target.id);
        this.store.revealed();
      } else if (
        !month ||
        month.status === 'failed' ||
        (month.status === 'ready' && !month.stale)
      ) {
        this.store.revealed();
      } else if (!this.gone) {
        // Near the screen it loads, and this runs again.
        this.gone = true;
        this.goTo(layout.blocks.find((block) => block.month === month.month)?.top ?? 0);
      }
    });
  }

  private goTo(top: number): void {
    this.asked.set(null);
    this.view.scrollTo(top);
  }

  /** Scrolls no more than it takes to see the photo's row whole. */
  private show(id: string): void {
    const row = findRow(this.layout(), id);
    if (!row) return;
    const [top, height] = [this.view.top(), this.view.height()];
    const under = row.top + row.height - height;
    if (row.top < top) this.goTo(row.top);
    else if (under > top) this.goTo(Math.min(under, row.top));
  }

  /** The arrow ran into photos not loaded yet: goes half a screen on, but never past them. */
  private goOn(arrow: Arrow): void {
    const id = this.keys.current();
    const row = id === null ? null : findRow(this.layout(), id);
    if (!row) return;
    const rests = this.layout().blocks.flatMap((block) => (block.rest ? [block.rest] : []));
    const [top, height] = [this.view.top(), this.view.height()];
    if (arrow === 'ArrowDown' || arrow === 'ArrowRight') {
      const rest = rests.find((other) => other.top > row.top);
      if (rest) this.goTo(Math.max(Math.min(top + height / 2, rest.top), top));
    } else {
      const rest = rests.findLast((other) => other.top < row.top);
      if (rest)
        this.goTo(Math.min(Math.max(top - height / 2, rest.top + rest.height - height), top));
    }
  }

  /** Goes to the place, or to what is left nearest to it. */
  private openAt({ at, part }: HeldPlace): void {
    const months = this.layout().blocks.map((block) => block.month);
    const month = nearestPeriod(months, at);
    if (month === null) this.passing.set(false);
    else {
      this.jump({ index: months.indexOf(month), part: month === at ? (part ?? 0) : 0 });
      this.opened.set(true);
    }
  }

  /** Goes to a place on the scale. */
  protected jump(place: Place): void {
    const layout = this.layout();
    const block = layout.blocks[place.index];
    if (!block) return;
    // Going elsewhere: the photo closed in the viewer is no longer looked for.
    this.store.revealed();
    this.opened.set(false);
    this.asked.set({ month: block.month, part: place.part });
    this.view.scrollTo(topOf(layout, place));
    this.pass();
  }

  protected drag(dragging: boolean): void {
    clearTimeout(this.rest);
    if (dragging) this.pass();
    else this.passing.set(false);
  }

  private pass(): void {
    clearTimeout(this.rest);
    this.passing.set(true);
    this.rest = setTimeout(() => this.passing.set(false), REST_MS);
  }

  /** Marks the photo as a favorite, or takes the mark off. */
  protected star(id: string): void {
    const item = this.store.items().find((other) => other.id === id);
    if (item) void this.favorites.set([id], !item.favorite, this.leaves(!item.favorite));
  }

  protected starSelection(favorite: boolean): void {
    void this.favorites.forSelection(
      () => this.store.starSelected(favorite),
      favorite,
      this.leaves(favorite),
    );
  }

  /** Under the Favorites condition a photo leaves the page with its star. */
  private leaves(favorite: boolean): boolean {
    return !favorite && this.store.query().favorite === true;
  }

  /** Changes the tags of the selection; what could not be changed stays selected. */
  protected async tagSelection(): Promise<void> {
    this.store.unselect(await this.tagging.selection([...this.store.selected()]));
  }

  /** Gives the selection a place; what could not be changed stays selected. */
  protected async placeSelection(): Promise<void> {
    this.store.unselect(await this.placing.open([...this.store.selected()]));
  }

  /** Adds the selection to an album; photos shown to the family on the way flip here too. */
  protected async addSelection(): Promise<void> {
    const items = this.store.selectedItems().map((item) => ({
      id: item.id,
      ownPrivate: item.canChangeVisibility && item.visibility === 'private',
    }));
    const outcome = await this.addToAlbum.run(items);
    if (!outcome) return;
    if (outcome.shared.length > 0) this.store.patchVisibility(outcome.shared, 'family');
    // Added only in part: what is still selected can be added again.
    if (outcome.complete) this.store.clearSelection();
  }

  /** How much of a month is selected; never all of it while some is not loaded. */
  protected monthState({ month, status, photos, videos }: MonthBlock): GroupState {
    const total = status === 'ready' ? photos + videos : Infinity;
    return groupState(this.store.pickedByMonth().get(month) ?? 0, total);
  }

  /** Says so when the photos of a range or a month could not all be loaded. */
  protected async gathered(ending: Promise<Gathered>): Promise<void> {
    if ((await ending) === 'failed') {
      this.snackBar.open(this.text('gallery.selection.failed'), undefined, { duration: UNDO_MS });
    }
  }

  /** Delete and Esc, wherever the focus is; the open photo has them to itself. */
  protected key(event: KeyboardEvent): void {
    const key = this.outlet()?.isActivated ? null : pageKey(event);
    if (key === 'escape') {
      if (this.store.gathering()) this.store.stopGathering();
      else if (this.selecting()) this.store.clearSelection();
    } else if (key === 'delete' && !this.store.gathering() && this.store.canDeleteSelection()) {
      event.preventDefault();
      void this.deleteSelection();
    }
  }

  /** The selection stays: the person may still change their mind in the dialog. */
  protected downloadSelection(): void {
    this.downloads.request({ assetIds: [...this.store.selected()] });
  }

  /** A deletion is under way: the key pressed again would send the same photos. */
  private deleting = false;

  protected async deleteSelection(): Promise<void> {
    if (this.deleting) return;
    // Several items ask first: a stray tile in a selection is easy to miss. One goes at once.
    const count = this.store.selectedCount();
    if (count > 1 && !(await this.confirmTrash({ count }))) return;
    this.deleting = true;
    try {
      const ids = await this.store.deleteSelected();
      // Someone else had deleted them all.
      if (ids.length === 0) return;
      this.snackBar
        .open(
          this.text('gallery.trash.moved', { count: ids.length }),
          this.text('gallery.trash.undo'),
          { duration: UNDO_MS },
        )
        .onAction()
        .subscribe(() => void this.undo(ids));
    } catch {
      this.snackBar.open(this.text('gallery.trash.failed'), undefined, { duration: UNDO_MS });
    } finally {
      this.deleting = false;
    }
  }

  private async confirmTrash(data: ConfirmTrashData): Promise<boolean> {
    const ref = this.dialog.open(ConfirmTrashDialog, { data });
    return (await firstValueFrom(ref.afterClosed())) === true;
  }

  /** Makes the selected photos documents, with Undo and Open. */
  protected async makeDocumentSelection(): Promise<void> {
    let ids: string[];
    try {
      ids = await this.store.makeDocuments();
    } catch {
      this.snackBar.open(this.text('gallery.documents.failed'), undefined, { duration: UNDO_MS });
      return;
    }
    if (ids.length === 0) return;
    this.actions
      .open(
        this.text('gallery.documents.moved', { count: ids.length }),
        [this.text('gallery.trash.undo'), this.text('gallery.documents.open')],
        { duration: UNDO_MS },
      )
      .subscribe((index) => {
        if (index === 0) void this.undoDocuments(ids);
        else
          void this.router.navigateByUrl(ids.length === 1 ? `/documents/${ids[0]}` : '/documents');
      });
  }

  /** A joining is under way: the same photos cannot be joined twice. */
  private joining = false;

  /** Joins the selected photos into one document, with Undo and Open. */
  protected async joinSelection(): Promise<void> {
    if (this.joining) return;
    const say = (key: string) =>
      this.snackBar.open(this.text(key, { max: MAX_PAGES }), undefined, { duration: UNDO_MS });
    if (this.store.selectedCount() > MAX_PAGES) {
      say('gallery.documents.tooMany');
      return;
    }
    this.joining = true;
    const chosen = this.store.selectedItems();
    const ids = chosen.map((item) => item.id);
    let id: string;
    let left: HoldingAlbum[] | null = [];
    try {
      // One private photo makes the document private, and the others leave their family albums.
      if (chosen.some((item) => item.visibility === 'private')) left = await this.hider.ask(ids);
      if (!left) return;
      id = await this.store.joinSelection();
    } catch (error) {
      const { code } = (error as { error?: { code?: unknown } | null }).error ?? {};
      say(
        code === 'PAGE_NOT_READY' ? 'gallery.documents.notReady' : 'gallery.documents.joinFailed',
      );
      return;
    } finally {
      this.joining = false;
    }
    this.actions
      .open(
        this.text('gallery.documents.joined'),
        [this.text('gallery.trash.undo'), this.text('gallery.documents.open')],
        { duration: UNDO_MS },
      )
      .subscribe((index) => {
        if (index === 0)
          this.undoJoin(id, ids, left).catch(() => say('gallery.documents.undoFailed'));
        else void this.router.navigateByUrl(`/documents/${id}`);
      });
  }

  /** Takes the document apart, and puts its photos back into the albums they have left. */
  private async undoJoin(
    id: string,
    ids: readonly string[],
    left: readonly HoldingAlbum[],
  ): Promise<void> {
    await this.store.undoJoin(id);
    if (left.length > 0 && this.hider.canPutBack(left)) await this.hider.putBack(left, ids);
  }

  private async undoDocuments(ids: string[]): Promise<void> {
    try {
      await this.store.undoDocuments(ids);
    } catch {
      this.snackBar.open(this.text('gallery.documents.undoFailed'), undefined, {
        duration: UNDO_MS,
      });
    }
  }

  /** Photos whose lock was pressed, until the server answers: pressed again they do nothing. */
  private readonly locking = new Set<string>();

  /** The lock on a tile: shows a private photo to the family, or makes a shown one private. */
  protected async switchLock(id: string): Promise<void> {
    const item = this.store.items().find((other) => other.id === id);
    if (!item || this.locking.has(id)) return;
    const visibility = item.visibility === 'private' ? 'family' : 'private';
    this.locking.add(id);
    try {
      const left = visibility === 'private' ? await this.hider.ask([id]) : [];
      if (!left) return;
      const changed = await this.store.setVisibility([id], visibility, left.length > 0);
      // Changed elsewhere already: the tile was out of date.
      if (changed.length === 0) this.store.patchVisibility([id], visibility);
      else this.offerUndo(changed, visibility, left);
    } catch {
      this.snackBar.open(this.text('gallery.visibility.failed'), undefined, { duration: UNDO_MS });
    } finally {
      this.locking.delete(id);
    }
  }

  /** Who sees the selection is being changed: the button pressed again would ask twice. */
  private changing = false;

  /** Shows the selection to the family or makes it private, with an Undo for what changed. */
  protected async changeVisibility(visibility: 'private' | 'family'): Promise<void> {
    if (this.changing) return;
    this.changing = true;
    const ids = [...this.store.selected()];
    try {
      const left = visibility === 'private' ? await this.hider.ask(ids) : [];
      if (!left) return;
      const changed = await this.store.setVisibility(ids, visibility, left.length > 0);
      this.store.clearSelection();
      if (changed.length > 0) this.offerUndo(changed, visibility, left);
    } catch {
      this.snackBar.open(this.text('gallery.visibility.failed'), undefined, { duration: UNDO_MS });
    } finally {
      this.changing = false;
    }
  }

  /**
   * Says who sees the photos now, with an Undo; without one when the photos have `left` albums the
   * person could not put them back into.
   */
  private offerUndo(
    changed: readonly string[],
    visibility: 'private' | 'family',
    left: readonly HoldingAlbum[],
  ): void {
    const key = visibility === 'family' ? 'gallery.visibility.shared' : 'gallery.visibility.hidden';
    const undo = this.hider.canPutBack(left) ? this.text('gallery.trash.undo') : undefined;
    this.snackBar
      .open(this.text(key, { count: changed.length }), undo, { duration: UNDO_MS })
      .onAction()
      .subscribe(() => {
        const undone =
          visibility === 'family' ? this.hideAgain(changed) : this.showAgain(changed, left);
        undone.catch(() =>
          this.snackBar.open(this.text('gallery.visibility.failed'), undefined, {
            duration: UNDO_MS,
          }),
        );
      });
  }

  /** They were private a moment ago: nothing is asked, should somebody have put them into an album. */
  private async hideAgain(ids: readonly string[]): Promise<void> {
    await this.store.setVisibility(ids, 'private', true);
  }

  private async showAgain(ids: readonly string[], left: readonly HoldingAlbum[]): Promise<void> {
    await this.store.setVisibility(ids, 'family', false);
    await this.hider.putBack(left, ids);
  }

  private async undo(ids: string[]): Promise<void> {
    try {
      await this.store.restore(ids);
    } catch {
      this.snackBar.open(this.text('gallery.trash.restoreFailed'), undefined, {
        duration: UNDO_MS,
      });
    }
  }

  protected pick(input: HTMLInputElement): void {
    void this.files.take(Array.from(input.files ?? []));
    input.value = '';
  }

  /** A scoped key for the snack-bar; the keys are listed at the top for transloco-keys-manager. */
  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}
