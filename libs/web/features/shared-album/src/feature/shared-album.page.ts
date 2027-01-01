import { DOCUMENT } from '@angular/common';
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
import { MatIconModule } from '@angular/material/icon';
import { Title } from '@angular/platform-browser';
import { ActivatedRoute, RouterLink, RouterOutlet } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService } from '@swarm-keeper/web-core';
import {
  type KeyRows,
  PhotoTile,
  TileKeys,
  TileSizeService,
  justify,
  loadNearEnd,
  tokenPx,
} from '@swarm-keeper/web-ui';
import { map } from 'rxjs';
import { type GuestItem, SharedAlbumStore } from '../data-access';
import { AlbumCover, NotAvailable } from '../ui';
import { GuestPictures } from './guest-pictures';

/** Until the container is measured (and in tests), rows are laid out for this width. */
const FALLBACK_WIDTH = 960;

/**
 * `/s/:secret`: one album for friends without an account, its cover and below it the photos,
 * oldest first in justified rows. A tile opens the viewer (`photos/:id`) in the outlet, over them.
 * The page asks nothing about who is looking, and its address, which is the key to the album, goes
 * to no other site.
 */
@Component({
  selector: 'sk-shared-album-page',
  imports: [
    AlbumCover,
    MatButtonModule,
    MatIconModule,
    NotAvailable,
    PhotoTile,
    RouterLink,
    RouterOutlet,
    TranslocoPipe,
  ],
  templateUrl: './shared-album.page.html',
  styleUrl: './shared-album.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SharedAlbumPage {
  protected readonly store = inject(SharedAlbumStore);
  private readonly pictures = inject(GuestPictures);
  protected readonly lang = inject(AppearanceService).lang;
  protected readonly secret = toSignal(
    inject(ActivatedRoute).paramMap.pipe(map((params) => params.get('secret') ?? '')),
    { requireSync: true },
  );

  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly canvas = viewChild<ElementRef<HTMLElement>>('canvas');
  /** Read as an element: the button is a Material component, and that is what a bare ref gives. */
  private readonly sentinel = viewChild('sentinel', { read: ElementRef<HTMLElement> });
  private readonly width = signal(0);
  private readonly rowHeight = inject(TileSizeService).rowHeight;
  protected readonly gapPx = tokenPx('--space-0', 2);

  protected readonly cover = computed(() => {
    const cover = this.store.album()?.cover;
    return cover ? this.pictures.picture(cover.id, 'preview', cover.pictureVersion) : null;
  });

  /** The album's photos in justified rows. */
  protected readonly rows = computed(() => {
    const items = this.store.items();
    const width = this.width() || FALLBACK_WIDTH;
    return justify(items, width, this.rowHeight(), this.gapPx).map((row) => ({
      height: row.height,
      tiles: row.tiles.map((tile) => ({
        item: items[tile.index] as GuestItem,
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
    canSelect: () => false,
    toggle: () => undefined,
    stretch: () => undefined,
    // Nothing sticks to the top here.
    edge: () => 0,
    more: () => void this.store.loadMore(),
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    const title = inject(Title);
    const ours = title.getTitle();
    // Before anything is asked for: a picture's address leads to the storage, another site.
    // Made by hand: Angular's Meta would go into the first download of everybody.
    const document = inject(DOCUMENT);
    const referrer = document.createElement('meta');
    referrer.name = 'referrer';
    referrer.content = 'no-referrer';
    document.head.append(referrer);
    destroyRef.onDestroy(() => {
      referrer.remove();
      title.setTitle(ours);
    });
    effect(() => {
      const secret = this.secret();
      untracked(() => {
        // Together: no tile is ever drawn with another link's address.
        this.pictures.secret.set(secret);
        void this.store.open(secret);
      });
    });
    // Runs before the template is updated, so before the cover is there.
    effect(() => title.setTitle(this.store.album()?.title ?? ours));
    loadNearEnd({
      sentinel: this.sentinel,
      items: this.store.items,
      loadMore: () => this.store.loadMore(),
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
}
