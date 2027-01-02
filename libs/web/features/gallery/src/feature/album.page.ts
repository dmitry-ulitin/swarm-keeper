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
import { AppearanceService, AuthService, DownloadHub, type Gathered } from '@swarm-keeper/web-core';
import {
  type KeyRows,
  PhotoTile,
  TileKeys,
  TileSizeService,
  TileSizeSwitch,
  justify,
  holdPlace,
  keepBarFocus,
  loadNearEnd,
  pageKey,
  tokenPx,
} from '@swarm-keeper/web-ui';
import { firstValueFrom, map } from 'rxjs';
import {
  type AlbumItem,
  type AlbumLink,
  AlbumLinkApi,
  AlbumStore,
  type HoldingAlbum,
} from '../data-access';
import {
  AlbumFormDialog,
  type AlbumFormData,
  type AlbumFormResult,
  ConfirmAlbumDeleteDialog,
  type ConfirmAlbumDeleteData,
  ConfirmTrashDialog,
  type ConfirmTrashData,
  SelectionBar,
  ShareAlbumDialog,
  type ShareAlbumData,
  SharePrivateDialog,
  type SharePrivateData,
  type SharePrivateResult,
} from '../ui';
import { FavoriteStar } from './favorite-star';
import { HidePhotos } from './hide-photos';
import { PhotoPlacing } from './photo-placing';
import { PhotoTagging } from './photo-tagging';
import { TilePress } from './tile-press';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.album.removed, gallery.album.failed, gallery.album.othersPhotos)
 * t(gallery.trash.moved, gallery.trash.undo, gallery.trash.failed, gallery.trash.restoreFailed)
 * t(gallery.visibility.shared, gallery.visibility.hidden, gallery.visibility.failed)
 * t(gallery.selection.failed)
 * t(gallery.share.gone, gallery.share.failed)
 * t(gallery.album.nowPrivate, gallery.album.stillSeen, gallery.album.linkClosed)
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
    TileSizeSwitch,
    TranslocoPipe,
    MatTooltipModule,
  ],
  templateUrl: './album.page.html',
  styleUrl: './album.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'key($event)' },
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
  private readonly favorites = inject(FavoriteStar);
  private readonly tagging = inject(PhotoTagging);
  private readonly placing = inject(PhotoPlacing);
  private readonly hider = inject(HidePhotos);
  private readonly links = inject(AlbumLinkApi);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly lang = this.appearance.lang;
  /** Nobody else is in the family: nothing here speaks of private and family. */
  protected readonly personal = this.auth.personal;
  protected readonly albumId = toSignal(
    inject(ActivatedRoute).paramMap.pipe(map((params) => params.get('albumId') ?? '')),
    { requireSync: true },
  );
  /** Tiles can be selected by whoever sees them: viewers too, to download them. */
  protected readonly canSelect = computed(() => this.auth.permissions().includes('asset:read'));
  /**
   * Tags and Place for the selection: whoever may upload describes what the family sees, and
   * everyone their own, a viewer too.
   */
  protected readonly canDescribe = computed(
    () =>
      this.auth.permissions().includes('asset:create') ||
      this.store.selectionVisibility().canChange,
  );
  protected readonly selecting = computed(
    () => this.store.selectedCount() > 0 || this.store.gathering(),
  );
  protected readonly hasMenu = computed(() => {
    const album = this.store.album();
    return (
      !!album &&
      (album.count > 0 ||
        album.canEdit ||
        album.canDelete ||
        this.offersLink(album) ||
        (album.canChangeVisibility && !this.personal()))
    );
  });

  /** Show to friends: to open a link, or to close the one there is. */
  protected offersLink(album: { canOpenLink: boolean; canCloseLink: boolean; linkOpen: boolean }) {
    return album.canOpenLink || (album.linkOpen && album.canCloseLink);
  }

  protected readonly press = new TilePress({
    canSelect: () => this.canSelect(),
    selecting: () => this.selecting(),
    toggle: (id) => this.store.toggle(id),
    selectTo: (id) => void this.gathered(this.store.selectTo(id)),
  });

  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly bar = viewChild(SelectionBar, { read: ElementRef<HTMLElement> });
  private readonly canvas = viewChild<ElementRef<HTMLElement>>('canvas');
  /** The viewer over the album. */
  private readonly outlet = viewChild(RouterOutlet);
  /** Read as an element: the button is a Material component, and that is what a bare ref gives. */
  private readonly sentinel = viewChild('sentinel', { read: ElementRef<HTMLElement> });
  private readonly width = signal(0);
  private readonly rowHeight = inject(TileSizeService).rowHeight;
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

  protected readonly keys = new TileKeys({
    canvas: this.canvas,
    rows: computed<KeyRows>(() => {
      const rows = this.rows().map((row) => ({
        tiles: row.tiles.map((tile) => ({ id: tile.item.id, width: tile.width })),
      }));
      return this.store.nextCursor() ? [...rows, null] : rows;
    }),
    gap: this.gapPx,
    canSelect: () => this.canSelect(),
    toggle: (id) => this.store.toggle(id),
    stretch: (from, to, fresh) => this.store.stretch(from, to, fresh),
    open: (id) =>
      void this.router.navigate(['/albums', this.albumId(), 'photos', id], {
        state: { fromAlbum: true },
      }),
    star: (id) => {
      if (!this.selecting()) this.star(id);
    },
    edge: () => this.heading()?.nativeElement.getBoundingClientRect().bottom ?? 0,
    more: () => void this.store.loadMore(),
  });

  constructor() {
    effect(() => {
      const id = this.albumId();
      untracked(() => void this.store.open(id));
    });
    keepBarFocus({
      state: () => [this.selecting(), this.store.gathering()],
      heading: this.heading,
      bar: this.bar,
      canvas: this.canvas,
    });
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
    const destroyRef = this.destroyRef;
    // The store belongs to the route and outlives the page.
    destroyRef.onDestroy(() => this.store.stopGathering());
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

  /** Marks the photo as a favorite, or takes the mark off: it stays in the album either way. */
  protected star(id: string): void {
    const item = this.store.items().find((other) => other.id === id);
    if (item) void this.favorites.set([id], !item.favorite, false);
  }

  protected starSelection(favorite: boolean): void {
    void this.favorites.forSelection(() => this.store.starSelected(favorite), favorite, false);
  }

  /** Changes the tags of the selection; what could not be changed stays selected. */
  protected async tagSelection(): Promise<void> {
    this.store.unselect(await this.tagging.selection([...this.store.selected()]));
  }

  /** Gives the selection a place; what could not be changed stays selected. */
  protected async placeSelection(): Promise<void> {
    this.store.unselect(await this.placing.open([...this.store.selected()]));
  }

  protected selectAll(): void {
    void this.gathered(this.store.selectAll());
  }

  /** Says so when the rest of the photos could not be loaded. */
  private async gathered(ending: Promise<Gathered>): Promise<void> {
    if ((await ending) === 'failed') this.say(this.text('gallery.selection.failed'));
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

  /** What the album's name does not tell: its photos stay the family's, and its link is closed. */
  protected async makePrivate(): Promise<void> {
    const album = this.store.album();
    if (!(await this.attempt(() => this.store.setVisibility('private', false))) || !album) return;
    const also = [
      ...(album.count > 0 ? [this.text('gallery.album.stillSeen')] : []),
      ...(album.linkOpen ? [this.text('gallery.album.linkClosed')] : []),
    ];
    if (also.length > 0) this.say([this.text('gallery.album.nowPrivate'), ...also].join(' '));
  }

  /** Asks first when the album holds the caller's private photos: the family will see them. */
  protected async makeFamily(): Promise<void> {
    const count = this.store.album()?.ownPrivateCount ?? 0;
    if (count > 0) {
      const answer = await this.ask<SharePrivateDialog, SharePrivateData, SharePrivateResult>(
        SharePrivateDialog,
        { count, mode: 'album' },
      );
      if (answer !== 'share') return;
    }
    await this.attempt(() => this.store.setVisibility('family', count > 0));
  }

  /** The link is being read before its dialog opens: a second press does nothing. */
  private sharing = false;

  /** The album's page is no longer what is looked at: gone, on another album, or under a photo. */
  private left(albumId: string): boolean {
    return this.destroyRef.destroyed || this.albumId() !== albumId || !!this.outlet()?.isActivated;
  }

  /** The link to friends; afterwards the album says what became of it. */
  protected async shareAlbum(): Promise<void> {
    const album = this.store.album();
    if (!album || this.sharing) return;
    this.sharing = true;
    try {
      let link: AlbumLink | null = null;
      if (album.linkOpen) link = await this.links.get(album.id);
      if (this.left(album.id)) return;
      await this.ask<ShareAlbumDialog, ShareAlbumData, void>(ShareAlbumDialog, {
        visibility: album.visibility,
        personal: this.personal(),
        canOpen: album.canOpenLink,
        link,
        actions: {
          open: () => this.links.open(album.id),
          replace: () => this.links.replace(album.id),
          close: () => this.links.close(album.id),
        },
      });
    } catch (error) {
      if (this.left(album.id)) return;
      const gone = errorCode(error) === 'LINK_NOT_FOUND';
      this.say(this.text(gone ? 'gallery.share.gone' : 'gallery.share.failed'));
    } finally {
      this.sharing = false;
    }
    await this.store.reloadAlbum();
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

  /** A deletion is under way: the key pressed again would send the same photos. */
  private deleting = false;

  protected async deleteSelection(): Promise<void> {
    if (this.deleting) return;
    // Several items ask first: a stray tile in a selection is easy to miss. One goes at once.
    const count = this.store.selectedCount();
    if (count > 1) {
      const sure = await this.ask<ConfirmTrashDialog, ConfirmTrashData, boolean>(
        ConfirmTrashDialog,
        { count },
      );
      if (sure !== true) return;
    }
    this.deleting = true;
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
    } finally {
      this.deleting = false;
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
      const changed = await this.store.setPhotoVisibility(visibility, [id], left.length > 0);
      // Changed elsewhere already: the tile was out of date.
      if (changed.length === 0) this.store.patchVisibility([id], visibility);
      else this.offerUndo(changed, visibility, left);
    } catch {
      this.say(this.text('gallery.visibility.failed'));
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
      const changed = await this.store.setPhotoVisibility(visibility, ids, left.length > 0);
      this.store.clearSelection();
      if (changed.length > 0) this.offerUndo(changed, visibility, left);
    } catch {
      this.say(this.text('gallery.visibility.failed'));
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
        undone.catch(() => this.say(this.text('gallery.visibility.failed')));
      });
  }

  /** They were private a moment ago: nothing is asked, should somebody have put them into an album. */
  private async hideAgain(ids: readonly string[]): Promise<void> {
    await this.store.setPhotoVisibility('private', ids, true);
  }

  private async showAgain(ids: readonly string[], left: readonly HoldingAlbum[]): Promise<void> {
    await this.store.setPhotoVisibility('family', ids, false);
    if (left.length === 0) return;
    await this.hider.putBack(left, ids);
    // They may have come back into this very album.
    await this.store.reload();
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
