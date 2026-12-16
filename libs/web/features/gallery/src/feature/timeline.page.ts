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
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import type { TimelineItem } from '../data-access';
import {
  AppearanceService,
  AuthService,
  UploadHub,
  filesFromDrop,
  isArchive,
} from '@swarm-keeper/web-core';
import { TimelineStore } from '../data-access';
import { PhotoTile, justify } from '@swarm-keeper/web-ui';
import { ConfirmTrashDialog, type ConfirmTrashData, MonthHeading, SelectionBar } from '../ui';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.dropped, gallery.archives, gallery.show, gallery.trash.moved, gallery.trash.undo, gallery.trash.failed)
 * t(gallery.trash.restoreFailed, gallery.visibility.shared, gallery.visibility.hidden)
 * t(gallery.visibility.failed)
 */

/** A press this long on a tile selects it. */
export const LONG_PRESS_MS = 500;
/** The trash snack-bar, with its Undo, stays this long. */
const UNDO_MS = 8000;

/** Until the container is measured (and in tests), rows are laid out for this width. */
const FALLBACK_WIDTH = 960;

/** A CSS length token in px, read from the document; `fallback` when it is not available. */
function tokenPx(name: string, fallback: number): number {
  if (typeof document === 'undefined') return fallback;
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * `/`: the family's photos and videos by month, in justified rows; drop files to upload. A tile
 * opens the viewer (`/photos/:id`) in the outlet, over the timeline.
 */
@Component({
  selector: 'sk-timeline-page',
  imports: [
    MatButtonModule,
    MatIconModule,
    MonthHeading,
    PhotoTile,
    RouterLink,
    RouterOutlet,
    SelectionBar,
    TranslocoPipe,
  ],
  templateUrl: './timeline.page.html',
  // The store lives and dies with the page: its timers stop when the page goes, and a later
  // visit (another account after sign-out) never sees the previous items.
  providers: [TimelineStore],
  styleUrl: './timeline.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'escape()' },
})
export class TimelinePage {
  protected readonly store = inject(TimelineStore);
  private readonly auth = inject(AuthService);
  private readonly appearance = inject(AppearanceService);
  private readonly hub = inject(UploadHub);
  private readonly snackBar = inject(MatSnackBar);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);

  protected readonly lang = this.appearance.lang;
  protected readonly family = computed(() => this.auth.activeFamily());
  protected readonly canUpload = computed(() => this.auth.permissions().includes('asset:create'));
  /** Tiles can be selected by whoever may delete something; viewers get no check rings. */
  protected readonly canSelect = computed(() => this.auth.permissions().includes('asset:delete'));
  protected readonly selecting = computed(() => this.store.selectedCount() > 0);

  /** A long press in progress: its timer and where it started. */
  private press: {
    timer: ReturnType<typeof setTimeout>;
    x: number;
    y: number;
    touch: boolean;
  } | null = null;
  /** A long press just selected a tile: the click that ends it does nothing else. */
  private longPressed = false;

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

  /** Month groups with their counts and justified rows. */
  protected readonly sections = computed(() => {
    const months = new Map(this.store.months().map((m) => [m.month, m]));
    const width = this.width() || FALLBACK_WIDTH;
    return this.store.groups().map((group) => ({
      month: group.month,
      photos: months.get(group.month)?.photos ?? 0,
      videos: months.get(group.month)?.videos ?? 0,
      rows: justify(group.items, width, this.rowHeight(), this.gap).map((row) => ({
        height: row.height,
        tiles: row.tiles.map((tile) => ({
          item: group.items[tile.index] as TimelineItem,
          width: tile.width,
        })),
      })),
    }));
  });

  protected readonly empty = computed(
    () => !this.store.loading() && !this.store.error() && this.store.items().length === 0,
  );

  constructor() {
    if (this.family()) void this.store.load();
    // Near the end of what is loaded, load the next page.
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
    // RouterLink ignores preventDefault: while selecting, a tile's click is taken before it
    // reaches the link (capture phase), so it toggles the tile instead of opening the viewer.
    const host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
    const onClick = (event: MouseEvent) => this.tileClick(event);
    host.addEventListener('click', onClick, true);
    destroyRef.onDestroy(() => {
      host.removeEventListener('click', onClick, true);
      this.cancelPress();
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

  protected startPress(event: PointerEvent, id: string): void {
    if (!this.canSelect() || (event.button ?? 0) !== 0) return;
    // A long press whose click never came (released off the tile, or eaten by a touch context
    // menu) must not swallow this press's click.
    this.longPressed = false;
    this.cancelPress();
    this.press = {
      x: event.clientX ?? 0,
      y: event.clientY ?? 0,
      touch: event.pointerType === 'touch',
      timer: setTimeout(() => {
        this.press = null;
        this.longPressed = true;
        this.store.toggle(id);
      }, LONG_PRESS_MS),
    };
  }

  /** A press that moves is a scroll, not a long press. */
  protected movePress(event: PointerEvent): void {
    if (!this.press) return;
    const slop = tokenPx('--space-2', 8);
    if (
      Math.hypot((event.clientX ?? 0) - this.press.x, (event.clientY ?? 0) - this.press.y) > slop
    ) {
      this.cancelPress();
    }
  }

  protected cancelPress(): void {
    if (this.press) clearTimeout(this.press.timer);
    this.press = null;
  }

  /** A touch long press opens no link menu. */
  protected contextMenu(event: Event): void {
    if (this.longPressed || this.press?.touch) event.preventDefault();
  }

  private tileClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    const link = target?.closest('a[data-test="photo-link"]');
    if (!link) return;
    // The check ring handles its own clicks.
    if (target?.closest('[data-test="tile-check"]')) {
      this.longPressed = false;
      return;
    }
    const id = link.getAttribute('data-id');
    if (this.longPressed) {
      this.longPressed = false;
    } else if (this.selecting() && id) {
      this.store.toggle(id);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  protected escape(): void {
    if (this.selecting()) this.store.clearSelection();
  }

  protected async deleteSelection(): Promise<void> {
    // Several items ask first: a stray tile in a selection is easy to miss. One goes at once.
    const count = this.store.selectedCount();
    if (count > 1 && !(await this.confirmTrash({ count }))) return;
    try {
      const ids = await this.store.deleteSelected();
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
    }
  }

  private async confirmTrash(data: ConfirmTrashData): Promise<boolean> {
    const ref = this.dialog.open(ConfirmTrashDialog, { data });
    return (await firstValueFrom(ref.afterClosed())) === true;
  }

  /** Shows the selection to the family or makes it private, with an Undo for what changed. */
  protected async changeVisibility(visibility: 'private' | 'family'): Promise<void> {
    let changed: string[];
    try {
      changed = await this.store.setVisibility([...this.store.selected()], visibility);
    } catch {
      this.snackBar.open(this.text('gallery.visibility.failed'), undefined, { duration: UNDO_MS });
      return;
    }
    this.store.clearSelection();
    if (changed.length === 0) return;
    const key = visibility === 'family' ? 'gallery.visibility.shared' : 'gallery.visibility.hidden';
    this.snackBar
      .open(this.text(key, { count: changed.length }), this.text('gallery.trash.undo'), {
        duration: UNDO_MS,
      })
      .onAction()
      .subscribe(() => {
        const back = visibility === 'family' ? 'private' : 'family';
        this.store.setVisibility(changed, back).catch(() => {
          this.snackBar.open(this.text('gallery.visibility.failed'), undefined, {
            duration: UNDO_MS,
          });
        });
      });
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

  protected over(event: DragEvent): void {
    if (this.canUpload()) event.preventDefault();
  }

  protected async drop(event: DragEvent): Promise<void> {
    if (!this.canUpload() || !event.dataTransfer) return;
    event.preventDefault();
    this.handOver(await filesFromDrop(event.dataTransfer));
  }

  protected pick(input: HTMLInputElement): void {
    this.handOver(Array.from(input.files ?? []));
    input.value = '';
  }

  /** A scoped key for the snack-bar; the keys are listed at the top for transloco-keys-manager. */
  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }

  private handOver(files: File[]): void {
    if (files.length === 0) return;
    this.hub.enqueue(files);
    // An archive is not unpacked: say so, or it looks as if it were uploading.
    const archives = files.filter((file) => isArchive(file));
    const message =
      archives.length > 0
        ? this.text('gallery.archives', { count: archives.length, name: archives[0]!.name })
        : this.text('gallery.dropped', { count: files.length });
    this.snackBar
      .open(message, this.text('gallery.show'), { duration: 6000 })
      .onAction()
      .subscribe(() => void this.router.navigateByUrl('/upload'));
  }
}
