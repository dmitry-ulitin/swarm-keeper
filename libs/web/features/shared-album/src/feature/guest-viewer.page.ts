import { Location } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MAT_TOOLTIP_DEFAULT_OPTIONS, MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService } from '@swarm-keeper/web-core';
import { MediaView, PhotoZoom, StageGestures, ZOOM_STEP, formatTaken } from '@swarm-keeper/web-ui';
import { map } from 'rxjs';
import { GuestViewerStore } from '../data-access';
import { GuestPictures } from './guest-pictures';

/** What the viewer listens to besides the arrows. */
const KEYS = new Set(['Escape', '+', '=', '-', '0']);

/**
 * `/s/:secret/photos/:id`: one photo or video of a shared album full screen over the album, which
 * stays rendered (and scrolled) beneath. Arrows, ← →, and a swipe page through the album; paging
 * replaces the URL, so Back leaves the viewer. Esc or close returns to the album. A photo can be
 * enlarged (`PhotoZoom`): then a drag moves it, and Esc shows it whole first. It tells the date and
 * gives the file, and nothing else.
 */
@Component({
  selector: 'sk-guest-viewer-page',
  imports: [
    MatButtonModule,
    MatIconModule,
    MatTooltipModule,
    MediaView,
    StageGestures,
    TranslocoPipe,
  ],
  templateUrl: './guest-viewer.page.html',
  styleUrl: './guest-viewer.page.scss',
  // The viewer is dark in both themes: its tooltips take the viewer's colors (styles.scss). They
  // let clicks through: one not placed yet lies in the corner, over the button that closes, and on
  // a laptop with a touch screen it would take the tap.
  providers: [
    GuestViewerStore,
    PhotoZoom,
    {
      provide: MAT_TOOLTIP_DEFAULT_OPTIONS,
      useValue: {
        tooltipClass: 'sk-viewer-tooltip',
        showDelay: 300,
        disableTooltipInteractivity: true,
      },
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'key($event)' },
})
export class GuestViewerPage {
  protected readonly store = inject(GuestViewerStore);
  protected readonly zoom = inject(PhotoZoom);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly dialogs = inject(MatDialog);
  private readonly pictures = inject(GuestPictures);
  private readonly lang = inject(AppearanceService).lang;
  private readonly id = toSignal(
    inject(ActivatedRoute).paramMap.pipe(map((params) => params.get('id') ?? '')),
    { requireSync: true },
  );
  /** Opened from a tile: closing goes back in history, so the album beneath keeps its place. */
  private readonly fromTile = this.openedFromTile();
  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');
  private readonly mediaView = viewChild(MediaView);
  /** A step asked for while the next item was loading: taken as soon as it arrives. */
  private pending: 'previous' | 'next' | null = null;
  /** A step's navigation is under way: the store still holds the item being left. */
  private navigating = false;
  /** On the way back to the album: another step back would leave it. */
  private closing = false;

  protected readonly date = computed(() => {
    const takenAt = this.store.view()?.item.takenAt;
    return takenAt ? formatTaken(takenAt, this.lang()) : null;
  });
  /** What Download gives: the file of what is on the screen. */
  protected readonly file = computed(() => {
    const item = this.store.view()?.item;
    return item ? this.pictures.picture(item.id, 'file', 0) : null;
  });

  /** The stage has a photo or waits for one: a pinch is not for the page. */
  protected readonly photoStage = computed(() => {
    const status = this.store.status();
    const video = this.store.view()?.item.kind === 'video';
    return status !== 'missing' && status !== 'error' && !video;
  });

  constructor() {
    effect(() => {
      const item = this.store.view()?.item;
      this.zoom.photo.set(item?.kind === 'photo' ? item : null);
    });
    effect(() => this.zoom.picture.set(this.mediaView()?.shown() ?? null));
    effect(() => {
      const secret = this.pictures.secret();
      const id = this.id();
      untracked(() => void this.store.open(secret, id));
    });
    effect(() => {
      if (this.store.status() === 'loading' || !this.pending) return;
      const step = this.pending;
      this.pending = null;
      untracked(() => this.step(step));
    });
    // The page beneath must not scroll under the viewer.
    const root = document.documentElement;
    root.style.overflow = 'hidden';
    // The room kept for the scrollbar (scrollbar-gutter) shows the root: dark, like the viewer.
    root.style.background = 'var(--viewer-bg)';
    inject(DestroyRef).onDestroy(() => {
      root.style.overflow = '';
      root.style.background = '';
      const tile = `a[data-test="guest-tile"][data-id="${CSS.escape(this.id())}"]`;
      setTimeout(() => document.querySelector<HTMLElement>(tile)?.focus());
    });
    afterNextRender(() => this.dialog()?.nativeElement.focus());
    // A control that had the focus is gone (Next at the last photo): it stays in the viewer, or
    // Tab would go to the tiles beneath.
    afterRenderEffect(() => {
      this.store.view();
      this.store.status();
      if (document.activeElement === document.body) this.dialog()?.nativeElement.focus();
    });
  }

  /** Pages to the neighbour, if there is one. */
  protected step(to: 'previous' | 'next'): void {
    if (this.navigating || this.store.status() === 'loading') {
      this.pending = to;
      return;
    }
    const id = this.store.view()?.[to];
    if (!id) return;
    this.navigating = true;
    void this.router
      .navigate(['/s', this.pictures.secret(), 'photos', id], { replaceUrl: true })
      .finally(() => (this.navigating = false));
  }

  protected zoomIn(): void {
    this.zoom.scaleBy(ZOOM_STEP);
  }

  protected zoomOut(): void {
    this.zoom.scaleBy(1 / ZOOM_STEP);
  }

  protected close(): void {
    if (this.closing) return;
    this.closing = true;
    if (this.fromTile) this.location.back();
    else void this.router.navigate(['/s', this.pictures.secret()]);
  }

  protected retry(): void {
    void this.store.open(this.pictures.secret(), this.id());
  }

  protected key(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    // A dialog over the viewer has the keys. The Esc that closed it is marked as handled: by then
    // it may no longer be among the open ones.
    if (event.defaultPrevented || this.dialogs.openDialogs.length) return;
    const arrow = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    if (!arrow && !KEYS.has(event.key)) return;
    // A focused video seeks with the arrows.
    if (arrow && event.target instanceof Element && event.target.closest('video')) return;
    event.preventDefault();
    if (arrow) this.step(event.key === 'ArrowLeft' ? 'previous' : 'next');
    else if (event.key === '+' || event.key === '=') this.zoomIn();
    else if (event.key === '-') this.zoomOut();
    else if (event.key === '0') this.zoom.reset();
    else if (!this.zoom.reset()) this.close();
  }

  private openedFromTile(): boolean {
    // After a reload the entry in history still has the state.
    const state =
      this.router.currentNavigation()?.extras.state ??
      (this.location.getState() as Record<string, unknown> | null);
    return state?.['fromAlbum'] === true;
  }
}
