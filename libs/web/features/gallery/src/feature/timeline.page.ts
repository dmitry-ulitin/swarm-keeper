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
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import type { TimelineItem } from '../data-access';
import {
  AppearanceService,
  AuthService,
  DownloadHub,
  filesFromDrop,
  isArchive,
  UploadHub,
} from '@swarm-keeper/web-core';
import { TimelineStore } from '../data-access';
import {
  ActionSnackBar,
  PhotoTile,
  TileSizeService,
  TileSizeSwitch,
  justify,
  holdPlace,
  loadNearEnd,
  tokenPx,
} from '@swarm-keeper/web-ui';
import { ConfirmTrashDialog, type ConfirmTrashData, MonthHeading, SelectionBar } from '../ui';
import { AddToAlbum } from './add-to-album';
import { TilePress } from './tile-press';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.dropped, gallery.archives, gallery.show, gallery.trash.moved, gallery.trash.undo, gallery.trash.failed)
 * t(gallery.trash.restoreFailed, gallery.visibility.shared, gallery.visibility.hidden)
 * t(gallery.visibility.failed)
 * t(gallery.documents.moved, gallery.documents.open, gallery.documents.failed, gallery.documents.undoFailed)
 */

export { LONG_PRESS_MS } from './tile-press';
/** The trash snack-bar, with its Undo, stays this long. */
const UNDO_MS = 8000;

/** Until the container is measured (and in tests), rows are laid out for this width. */
const FALLBACK_WIDTH = 960;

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
    TileSizeSwitch,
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
  private readonly downloads = inject(DownloadHub);
  private readonly appearance = inject(AppearanceService);
  private readonly hub = inject(UploadHub);
  private readonly snackBar = inject(MatSnackBar);
  private readonly actions = inject(ActionSnackBar);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);
  private readonly addToAlbum = inject(AddToAlbum);

  protected readonly lang = this.appearance.lang;
  protected readonly family = computed(() => this.auth.activeFamily());
  protected readonly canUpload = computed(() => this.auth.permissions().includes('asset:create'));
  /** Tiles can be selected by whoever sees them: viewers too, to download them. */
  protected readonly canSelect = computed(() => this.auth.permissions().includes('asset:read'));
  protected readonly selecting = computed(() => this.store.selectedCount() > 0);
  protected readonly canAddToAlbum = computed(() =>
    this.auth.permissions().includes('album:create'),
  );

  protected readonly press = new TilePress({
    canSelect: () => this.canSelect(),
    selecting: () => this.selecting(),
    toggle: (id) => this.store.toggle(id),
  });

  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  /** Read as an element: the button is a Material component, and that is what a bare ref gives. */
  private readonly sentinel = viewChild('sentinel', { read: ElementRef<HTMLElement> });
  private readonly width = signal(0);
  private readonly rowHeight = inject(TileSizeService).rowHeight;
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
    () =>
      !this.store.loading() &&
      !this.store.error() &&
      this.store.items().length === 0 &&
      !this.store.nextCursor(),
  );

  constructor() {
    if (this.family()) void this.store.load();
    holdPlace({
      container: this.container,
      heading: this.heading,
      rowHeight: this.rowHeight,
    });
    loadNearEnd({
      sentinel: this.sentinel,
      items: this.store.items,
      loadMore: () => this.store.loadMore(),
    });
    const destroyRef = inject(DestroyRef);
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

  /** Adds the selection to an album; photos shown to the family on the way flip here too. */
  protected async addSelection(): Promise<void> {
    const selected = this.store.selected();
    const items = this.store
      .items()
      .filter((item) => selected.has(item.id))
      .map((item) => ({
        id: item.id,
        ownPrivate: item.canChangeVisibility && item.visibility === 'private',
      }));
    const outcome = await this.addToAlbum.run(items);
    if (!outcome) return;
    if (outcome.shared.length > 0) this.store.patchVisibility(outcome.shared, 'family');
    this.store.clearSelection();
  }

  protected escape(): void {
    if (this.selecting()) this.store.clearSelection();
  }

  /** The selection stays: the person may still change their mind in the dialog. */
  protected downloadSelection(): void {
    this.downloads.request({ assetIds: [...this.store.selected()] });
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

  private async undoDocuments(ids: string[]): Promise<void> {
    try {
      await this.store.undoDocuments(ids);
    } catch {
      this.snackBar.open(this.text('gallery.documents.undoFailed'), undefined, {
        duration: UNDO_MS,
      });
    }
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
    await this.handOver(await filesFromDrop(event.dataTransfer));
  }

  protected pick(input: HTMLInputElement): void {
    void this.handOver(Array.from(input.files ?? []));
    input.value = '';
  }

  /** A scoped key for the snack-bar; the keys are listed at the top for transloco-keys-manager. */
  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }

  private async handOver(files: File[]): Promise<void> {
    if (files.length === 0) return;
    const taken = await this.hub.enqueue(files);
    // Such an archive is not unpacked: say so, or it looks as if it were uploading.
    const archives = files.filter((file) => isArchive(file));
    // Nothing else could go: the upload indicator says why, and nothing is uploading.
    if (archives.length === 0 && taken === 0) return;
    const message =
      archives.length > 0
        ? this.text('gallery.archives', { count: archives.length, name: archives[0]!.name })
        : this.text('gallery.dropped', { count: taken });
    this.snackBar
      .open(message, this.text('gallery.show'), { duration: 6000 })
      .onAction()
      .subscribe(() => void this.router.navigateByUrl('/upload'));
  }
}
