import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AppearanceService, AuthService } from '@swarm-keeper/web-core';
import { PhotoTile, justify } from '@swarm-keeper/web-ui';
import { firstValueFrom } from 'rxjs';
import { type TrashItem, TrashStore } from '../data-access';
import { ConfirmPurgeDialog, type ConfirmPurgeData } from '../ui';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(trash.restored, trash.alreadyLive, trash.purged, trash.failed)
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const SNACK_MS = 5000;
/** Until the container is measured (and in tests), rows are laid out for this width. */
const FALLBACK_WIDTH = 960;

/** A CSS length token in px, read from the document; `fallback` when it is not available. */
function tokenPx(name: string, fallback: number): number {
  if (typeof document === 'undefined') return fallback;
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * `/trash`: what the caller deleted (and, for owners and admins, the family's deleted shared
 * items), by the day it was deleted, with the days left before the nightly purge. A tile toggles
 * its selection; the selection is restored or, with `archive:purge-trash`, deleted forever.
 */
@Component({
  selector: 'sk-trash-page',
  imports: [MatButtonModule, MatIconModule, PhotoTile, TranslocoPipe],
  templateUrl: './trash.page.html',
  styleUrl: './trash.page.scss',
  // The store lives and dies with the page: a later visit (another account) starts empty.
  providers: [TrashStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'store.clearSelection()' },
})
export class TrashPage {
  protected readonly store = inject(TrashStore);
  private readonly auth = inject(AuthService);
  private readonly appearance = inject(AppearanceService);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);

  protected readonly lang = this.appearance.lang;
  protected readonly canPurge = computed(() =>
    this.auth.permissions().includes('archive:purge-trash'),
  );
  protected readonly selecting = computed(() => this.store.selectedCount() > 0);
  /** A request is under way: the actions wait for it. */
  protected readonly busy = signal(false);
  protected readonly empty = computed(
    () => this.store.status() === 'ready' && this.store.items().length === 0,
  );

  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly sentinel = viewChild<ElementRef<HTMLElement>>('sentinel');
  private readonly width = signal(0);
  private readonly rowHeight = computed(() =>
    this.appearance.uiSize() === 'large'
      ? tokenPx('--tile-size-large', 180)
      : tokenPx('--tile-size', 120),
  );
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

  constructor() {
    void this.store.load();
    effect((onCleanup) => {
      const el = this.sentinel()?.nativeElement;
      if (!el || typeof IntersectionObserver === 'undefined') return;
      const near = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) void this.store.loadMore();
        },
        { rootMargin: '800px' },
      );
      near.observe(el);
      onCleanup(() => near.disconnect());
    });
    const destroyRef = inject(DestroyRef);
    // A click anywhere on a tile toggles it; the check ring (the keyboard's control) handles its
    // own clicks and stops them.
    const host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const id = target?.closest('[data-test="trash-tile"]')?.getAttribute('data-id');
      if (id) this.store.toggle(id);
    };
    host.addEventListener('click', onClick);
    destroyRef.onDestroy(() => host.removeEventListener('click', onClick));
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

/** Whole days until the nightly purge takes it, rounded down; 0 on its last day. */
function daysLeft(item: TrashItem, now: number): number {
  return Math.max(0, Math.floor((Date.parse(item.expiresAt) - now) / DAY_MS));
}
