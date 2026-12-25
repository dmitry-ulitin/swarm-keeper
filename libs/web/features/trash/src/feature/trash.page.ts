import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AppearanceService, AuthService, type Gathered } from '@swarm-keeper/web-core';
import {
  GroupRing,
  type GroupState,
  type KeyRows,
  PhotoTile,
  TileKeys,
  TileSizeService,
  groupState,
  justify,
  keepBarFocus,
  loadNearEnd,
  pageKey,
  tokenPx,
} from '@swarm-keeper/web-ui';
import { firstValueFrom } from 'rxjs';
import { type TrashItem, TrashStore } from '../data-access';
import { ConfirmPurgeDialog, type ConfirmPurgeData } from '../ui';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(trash.restored, trash.alreadyLive, trash.purged, trash.failed, trash.selection.failed)
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const SNACK_MS = 5000;
/** Until the container is measured (and in tests), rows are laid out for this width. */
const FALLBACK_WIDTH = 960;

/**
 * `/trash`: what the caller deleted (and, for owners and admins, the family's deleted shared
 * items), by the day it was deleted, with the days left before the nightly purge. A tile toggles
 * its selection; the selection is restored or, with `archive:purge-trash`, deleted forever.
 */
@Component({
  selector: 'sk-trash-page',
  imports: [GroupRing, MatButtonModule, MatIconModule, PhotoTile, TranslocoPipe],
  templateUrl: './trash.page.html',
  styleUrl: './trash.page.scss',
  // The store lives and dies with the page: a later visit (another account) starts empty.
  providers: [TrashStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'key($event)' },
})
export class TrashPage {
  protected readonly store = inject(TrashStore);
  private readonly auth = inject(AuthService);
  private readonly appearance = inject(AppearanceService);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);

  protected readonly lang = this.appearance.lang;
  /** Nobody else is in the family: no locks. */
  protected readonly personal = this.auth.personal;
  protected readonly canPurge = computed(() =>
    this.auth.permissions().includes('archive:purge-trash'),
  );
  protected readonly selecting = computed(
    () => this.store.selectedCount() > 0 || this.store.gathering(),
  );
  /** A request is under way: the actions wait for it. */
  protected readonly busy = signal(false);
  protected readonly empty = computed(
    () => this.store.status() === 'ready' && this.store.items().length === 0,
  );

  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly canvas = viewChild<ElementRef<HTMLElement>>('canvas');
  private readonly bar = viewChild<ElementRef<HTMLElement>>('bar');
  /** Read as an element: the button is a Material component, and that is what a bare ref gives. */
  private readonly sentinel = viewChild('sentinel', { read: ElementRef<HTMLElement> });
  private readonly width = signal(0);
  private readonly rowHeight = inject(TileSizeService).rowHeight;
  private readonly gap = tokenPx('--space-0', 2);
  protected readonly gapPx = this.gap;

  /** Day groups with their heading and justified rows. */
  protected readonly sections = computed(() => {
    const width = this.width() || FALLBACK_WIDTH;
    const now = Date.now();
    const thisYear = new Date(now).getFullYear();
    return this.store.groups().map((group) => {
      const deleted = new Date(group.deletedAt);
      const date = new Intl.DateTimeFormat(this.lang(), {
        day: 'numeric',
        month: 'long',
        ...(deleted.getFullYear() === thisYear ? {} : { year: 'numeric' }),
      }).format(deleted);
      return {
        day: group.day,
        date,
        rows: justify(group.items, width, this.rowHeight(), this.gap).map((row) => ({
          height: row.height,
          tiles: row.tiles.map((tile) => {
            const item = group.items[tile.index] as TrashItem;
            return { item, width: tile.width, daysLeft: daysLeft(item, now) };
          }),
        })),
      };
    });
  });

  /** How much of each day is selected; never all of it while some is not loaded. */
  protected readonly days = computed<ReadonlyMap<string, GroupState>>(() => {
    const selected = this.store.selected();
    return new Map(
      this.store.groups().map(({ day, items, complete }) => {
        const count = items.filter((item) => selected.has(item.id)).length;
        return [day, groupState(count, complete ? items.length : Infinity)];
      }),
    );
  });

  /** The keyboard's place is the tile's check ring: tiles do not open here. */
  protected readonly keys = new TileKeys({
    canvas: this.canvas,
    rows: computed<KeyRows>(() => {
      const rows = this.sections().flatMap((section) =>
        section.rows.map((row) => ({
          tiles: row.tiles.map((tile) => ({ id: tile.item.id, width: tile.width })),
        })),
      );
      return this.store.nextCursor() ? [...rows, null] : rows;
    }),
    gap: this.gap,
    focusable: checkOf,
    canSelect: () => true,
    toggle: (id) => this.store.toggle(id),
    stretch: (from, to, fresh) => this.store.stretch(from, to, fresh),
    edge: () =>
      this.bar()?.nativeElement.getBoundingClientRect().bottom ?? tokenPx('--shell-bar-h', 0),
    more: () => void this.store.loadMore(),
  });
  /** The day of the tile with the focus: its ring is the tab stop before the tile. */
  protected readonly focusedDay = computed(() => {
    const id = this.keys.inside() ? this.keys.current() : null;
    if (id === null) return null;
    const holds = (item: TrashItem) => item.id === id;
    return this.store.groups().find((group) => group.items.some(holds))?.day ?? null;
  });

  constructor() {
    void this.store.load();
    loadNearEnd({
      sentinel: this.sentinel,
      items: this.store.items,
      loadMore: () => this.store.loadMore(),
    });
    keepBarFocus({
      state: () => [this.selecting(), this.store.gathering()],
      bar: this.bar,
      canvas: this.canvas,
    });
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => this.store.stopGathering());
    // A click anywhere on a tile toggles it, and with Shift selects up to it. It is caught on its
    // way down, before the check ring would handle it a second time.
    const host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
    const tileOf = (event: Event) =>
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-test="trash-tile"]')
        : null;
    const onClick = (event: MouseEvent) => {
      const tile = tileOf(event);
      const id = tile?.dataset['id'];
      if (!tile || !id) return;
      event.stopPropagation();
      if (event.shiftKey) void this.gathered(this.store.selectTo(id));
      else this.store.toggle(id);
      checkOf(tile)?.focus({ preventScroll: true });
    };
    // Shift+click would mark the text between two clicks.
    const onDown = (event: MouseEvent) => {
      if (event.shiftKey && tileOf(event)) event.preventDefault();
    };
    host.addEventListener('click', onClick, true);
    host.addEventListener('mousedown', onDown, true);
    destroyRef.onDestroy(() => {
      host.removeEventListener('click', onClick, true);
      host.removeEventListener('mousedown', onDown, true);
    });
    afterNextRender(() => {
      const container = this.container()?.nativeElement;
      if (container && typeof ResizeObserver !== 'undefined') {
        const resize = new ResizeObserver(([entry]) =>
          this.width.set(entry?.contentRect.width ?? 0),
        );
        resize.observe(container);
        destroyRef.onDestroy(() => resize.disconnect());
      }
    });
  }

  /** Delete and Esc, wherever the focus is. */
  protected key(event: KeyboardEvent): void {
    const key = pageKey(event);
    if (key === 'escape') {
      if (this.store.gathering()) this.store.stopGathering();
      else this.store.clearSelection();
    } else if (key === 'delete' && this.canPurge() && this.store.selectedCount() > 0) {
      if (this.busy() || this.store.gathering()) return;
      event.preventDefault();
      void this.purge();
    }
  }

  /** Says so when the rest of a day could not be loaded. */
  protected async gathered(ending: Promise<Gathered>): Promise<void> {
    if ((await ending) === 'failed') this.say(this.text('trash.selection.failed'));
  }

  protected async restore(): Promise<void> {
    await this.run(async () => {
      const { restored, alreadyLive } = await this.store.restoreSelected();
      const parts = [
        restored > 0 ? this.text('trash.restored', { count: restored }) : '',
        alreadyLive > 0 ? this.text('trash.alreadyLive', { count: alreadyLive }) : '',
      ];
      this.say(parts.filter(Boolean).join('. '));
    });
  }

  protected async purge(): Promise<void> {
    if (!(await this.confirm({ count: this.store.selectedCount(), all: false }))) return;
    await this.run(async () => {
      const purged = await this.store.purgeSelected();
      this.say(this.text('trash.purged', { count: purged }));
    });
  }

  protected async emptyTrash(): Promise<void> {
    if (!(await this.confirm({ count: this.store.items().length, all: true }))) return;
    await this.run(async () => {
      const purged = await this.store.empty();
      this.say(this.text('trash.purged', { count: purged }));
    });
  }

  private async confirm(data: ConfirmPurgeData): Promise<boolean> {
    const ref = this.dialog.open(ConfirmPurgeDialog, { data });
    return (await firstValueFrom(ref.afterClosed())) === true;
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await action();
    } catch {
      this.say(this.text('trash.failed'));
      void this.store.load();
    } finally {
      this.busy.set(false);
    }
  }

  private say(message: string): void {
    this.snackBar.open(message, undefined, { duration: SNACK_MS });
  }

  /** A scoped key for the snack-bar; the keys are listed at the top for transloco-keys-manager. */
  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}

/** The check ring of a tile. */
function checkOf(tile: HTMLElement): HTMLElement | null {
  return tile.querySelector<HTMLElement>('[data-test="tile-check"]');
}

/** Whole days until the nightly purge takes it, rounded down; 0 on its last day. */
function daysLeft(item: TrashItem, now: number): number {
  return Math.max(0, Math.floor((Date.parse(item.expiresAt) - now) / DAY_MS));
}
