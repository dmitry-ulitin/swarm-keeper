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
  tokenPx,
} from '@swarm-keeper/web-ui';
import { ConfirmTrashDialog, type ConfirmTrashData, MonthHeading, SelectionBar } from '../ui';
import { AddToAlbum } from './add-to-album';
import { TilePress } from './tile-press';
import { layoutTimeline, visibleBlocks } from './timeline-layout';
import { TimelineView } from './timeline-view';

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
/** The same for a month's heading. */
const FALLBACK_HEADING = 84;

/**
 * `/`: the family's photos and videos by month, in justified rows; drop files to upload. The whole
 * archive has its place on one tall canvas; only what is near the screen is loaded and rendered.
 * A tile opens the viewer (`/photos/:id`) in the outlet, over the timeline.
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
  private readonly canvas = viewChild<ElementRef<HTMLElement>>('canvas');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly bar = viewChild(SelectionBar, { read: ElementRef<HTMLElement> });
  /** As tall as a month's heading, which follows the size mode. */
  private readonly probe = viewChild<ElementRef<HTMLElement>>('probe');
  private readonly width = signal(0);
  private readonly headingHeight = signal(0);
  private readonly rowHeight = inject(TileSizeService).rowHeight;
  private readonly gap = tokenPx('--space-0', 2);
  protected readonly gapPx = this.gap;

  protected readonly layout = computed(() =>
    layoutTimeline(this.store.months(), {
      width: this.width() || FALLBACK_WIDTH,
      rowHeight: this.rowHeight(),
      gap: this.gap,
      heading: this.headingHeight() || FALLBACK_HEADING,
    }),
  );
  protected readonly view = new TimelineView({
    canvas: this.canvas,
    head: computed(() => this.bar() ?? this.heading()),
    layout: this.layout,
  });

  /** The photo whose tile holds the focus: its row stays, or the keyboard would lose its place. */
  protected readonly focused = signal<string | null>(null);
  /** What is rendered: a screen above and a screen below what is seen. */
  protected readonly blocks = computed(() => {
    const [top, height] = [this.view.top(), this.view.height()];
    return visibleBlocks(this.layout(), top - height, top + 2 * height, this.focused());
  });
  /** Rendered months with something to read, those on the screen first. */
  private readonly wanted = computed(
    () => {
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

  protected readonly empty = computed(
    () => this.store.loaded() && !this.store.error() && this.store.months().length === 0,
  );

  constructor() {
    if (this.family()) void this.store.load();
    effect(() => {
      const months = this.wanted();
      untracked(() => this.store.want(months));
    });
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const container = this.container()?.nativeElement;
      const probe = this.probe()?.nativeElement;
      if (!container || typeof ResizeObserver === 'undefined') return;
      const resize = new ResizeObserver(() => {
        this.width.set(container.clientWidth);
        this.headingHeight.set(probe?.offsetHeight ?? 0);
      });
      resize.observe(container);
      if (probe) resize.observe(probe);
      destroyRef.onDestroy(() => resize.disconnect());
    });
  }

  protected focusTile(event: FocusEvent): void {
    const link = (event.target as HTMLElement).closest<HTMLElement>('[data-id]');
    this.focused.set(link?.dataset['id'] ?? null);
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
