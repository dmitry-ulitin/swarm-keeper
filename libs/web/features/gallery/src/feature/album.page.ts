import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import type { ComponentType } from '@angular/cdk/portal';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatMenuModule } from '@angular/material/menu';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, Router, RouterLink, RouterOutlet } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AppearanceService, AuthService, DownloadHub } from '@swarm-keeper/web-core';
import { PhotoTile, justify } from '@swarm-keeper/web-ui';
import { firstValueFrom, map } from 'rxjs';
import { type AlbumItem, AlbumStore } from '../data-access';
import {
  AlbumFormDialog,
  type AlbumFormData,
  type AlbumFormResult,
  ConfirmAlbumDeleteDialog,
  type ConfirmAlbumDeleteData,
  ConfirmTrashDialog,
  type ConfirmTrashData,
  SelectionBar,
  SharePrivateDialog,
  type SharePrivateData,
  type SharePrivateResult,
} from '../ui';
import { TilePress, tokenPx } from './tile-press';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.album.removed, gallery.album.failed, gallery.album.othersPhotos)
 * t(gallery.trash.moved, gallery.trash.undo, gallery.trash.failed, gallery.trash.restoreFailed)
 * t(gallery.visibility.shared, gallery.visibility.hidden, gallery.visibility.failed)
 */

/** Snack-bars with an Undo stay this long (as on the timeline). */
const UNDO_MS = 8000;
/** Until the container is measured (and in tests), rows are laid out for this width. */
const FALLBACK_WIDTH = 960;

/** An API error's code, or null. */
function errorCode(error: unknown): string | null {
  const body = (error as { error?: { code?: unknown } } | null)?.error;
  return typeof body?.code === 'string' ? body.code : null;
}

/**
 * `/albums/:albumId`: one album's photos oldest first in justified rows, its header and menu, and
 * selection. A tile opens the viewer (`photos/:id`) in the outlet, over the album.
 */
@Component({
  selector: 'sk-album-page',
  imports: [
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    PhotoTile,
    RouterLink,
    RouterOutlet,
    SelectionBar,
    TranslocoPipe,
    MatTooltipModule,
  ],
  templateUrl: './album.page.html',
  styleUrl: './album.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'escape()' },
})
export class AlbumPage {
  protected readonly store = inject(AlbumStore);
  private readonly auth = inject(AuthService);
  private readonly downloads = inject(DownloadHub);
  private readonly appearance = inject(AppearanceService);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);

  protected readonly lang = this.appearance.lang;
  protected readonly albumId = toSignal(
    inject(ActivatedRoute).paramMap.pipe(map((params) => params.get('albumId') ?? '')),
    { requireSync: true },
  );
  /** Tiles can be selected by whoever sees them: viewers too, to download them. */
  protected readonly canSelect = computed(() => this.auth.permissions().includes('asset:read'));
  protected readonly selecting = computed(() => this.store.selectedCount() > 0);
  protected readonly hasMenu = computed(() => {
    const album = this.store.album();
    return (
      !!album && (album.count > 0 || album.canEdit || album.canDelete || album.canChangeVisibility)
    );
  });

  protected readonly press = new TilePress({
    canSelect: () => this.canSelect(),
    selecting: () => this.selecting(),
    toggle: (id) => this.store.toggle(id),
  });

  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly sentinel = viewChild<ElementRef<HTMLElement>>('sentinel');
  private readonly width = signal(0);
  private readonly rowHeight = computed(() =>
    this.appearance.uiSize() === 'large'
      ? tokenPx('--tile-size-large', 180)
      : tokenPx('--tile-size', 120),
  );
  protected readonly gapPx = tokenPx('--space-0', 2);

  /** The album's photos in justified rows. */
  protected readonly rows = computed(() => {
    const items = this.store.items();
    const width = this.width() || FALLBACK_WIDTH;
    return justify(items, width, this.rowHeight(), this.gapPx).map((row) => ({
      height: row.height,
      tiles: row.tiles.map((tile) => ({
        item: items[tile.index] as AlbumItem,
        width: tile.width,
      })),
    }));
  });

  constructor() {
    effect(() => {
      const id = this.albumId();
      untracked(() => void this.store.open(id));
    });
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

  protected escape(): void {
    if (this.selecting()) this.store.clearSelection();
  }

  protected async rename(): Promise<void> {
    const album = this.store.album();
    if (!album) return;
    const answer = await this.ask<AlbumFormDialog, AlbumFormData, AlbumFormResult>(
      AlbumFormDialog,
      { mode: 'rename', title: album.title },
    );
    if (!answer) return;
    await this.attempt(() => this.store.rename(answer.title));
  }

  protected async makePrivate(): Promise<void> {
    await this.attempt(() => this.store.setVisibility('private', false));
  }

  /** Asks first when the album holds the caller's private photos. */
  protected async makeFamily(): Promise<void> {
    const count = this.store.album()?.ownPrivateCount ?? 0;
    let share = false;
    if (count > 0) {
      const answer = await this.ask<SharePrivateDialog, SharePrivateData, SharePrivateResult>(
        SharePrivateDialog,
        { count, mode: 'album' },
      );
      if (!answer) return;
      share = answer === 'share';
    }
    await this.attempt(() => this.store.setVisibility('family', share));
  }

  protected async deleteAlbum(): Promise<void> {
    const album = this.store.album();
    if (!album) return;
    const sure = await this.ask<ConfirmAlbumDeleteDialog, ConfirmAlbumDeleteData, boolean>(
      ConfirmAlbumDeleteDialog,
      { title: album.title },
    );
    if (sure !== true) return;
    if (await this.attempt(() => this.store.deleteAlbum())) {
      void this.router.navigate(['/albums']);
    }
  }

  protected async removeSelection(): Promise<void> {
    try {
      const ids = await this.store.removeSelected();
      this.say(this.text('gallery.album.removed', { count: ids.length }));
    } catch {
      this.say(this.text('gallery.album.failed'));
    }
  }

  /** The selection stays: the person may still change their mind in the dialog. */
  protected downloadSelection(): void {
    this.downloads.request({ assetIds: [...this.store.selected()] });
  }

  /** Every item of the album the caller sees, as a ZIP. */
  protected download(): void {
    this.downloads.request({ albumId: this.albumId() });
  }

  protected async deleteSelection(): Promise<void> {
    // Several items ask first: a stray tile in a selection is easy to miss. One goes at once.
    const count = this.store.selectedCount();
    if (count > 1) {
      const sure = await this.ask<ConfirmTrashDialog, ConfirmTrashData, boolean>(
        ConfirmTrashDialog,
        { count },
      );
      if (sure !== true) return;
    }
    try {
      const ids = await this.store.deleteSelected();
      this.snackBar
        .open(
          this.text('gallery.trash.moved', { count: ids.length }),
          this.text('gallery.trash.undo'),
          { duration: UNDO_MS },
        )
        .onAction()
        .subscribe(() => {
          this.store.restore(ids).catch(() => this.say(this.text('gallery.trash.restoreFailed')));
        });
    } catch {
      this.say(this.text('gallery.trash.failed'));
    }
  }

  /** Shows the selected photos to the family or makes them private, with an Undo. */
  protected async changeVisibility(visibility: 'private' | 'family'): Promise<void> {
    let changed: string[];
    try {
      changed = await this.store.setPhotoVisibility(visibility);
    } catch {
      this.say(this.text('gallery.visibility.failed'));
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
        this.store
          .setPhotoVisibility(back, changed)
          .catch(() => this.say(this.text('gallery.visibility.failed')));
      });
  }

  /** Runs an album change; a failure says why. Returns whether it worked. */
  private async attempt(change: () => Promise<void>): Promise<boolean> {
    try {
      await change();
      return true;
    } catch (error) {
      const refused = errorCode(error) === 'ALBUM_HAS_OTHERS_PHOTOS';
      this.say(this.text(refused ? 'gallery.album.othersPhotos' : 'gallery.album.failed'));
      return false;
    }
  }

  private ask<C, D, R>(component: ComponentType<C>, data: D): Promise<R | undefined> {
    return firstValueFrom(this.dialog.open<C, D, R>(component, { data }).afterClosed());
  }

  private say(message: string): void {
    this.snackBar.open(message, undefined, { duration: UNDO_MS });
  }

  /** A scoped key for the snack-bar; the keys are listed at the top for transloco-keys-manager. */
  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}
