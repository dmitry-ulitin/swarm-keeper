import { Location } from '@angular/common';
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
import { MatIconModule } from '@angular/material/icon';
import { MAT_TOOLTIP_DEFAULT_OPTIONS, MatTooltipModule } from '@angular/material/tooltip';
import { MatDialog } from '@angular/material/dialog';
import { MatMenuModule } from '@angular/material/menu';
import { MatSnackBar } from '@angular/material/snack-bar';
import {
  ActionSnackBar,
  pictureUrl,
  sameTag,
  type MediaItem,
  MediaView,
  PhotoZoom,
  StageGestures,
  ZOOM_STEP,
  formatOffset,
  formatTaken,
} from '@swarm-keeper/web-ui';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import {
  AppearanceService,
  AuthService,
  type MayLeave,
  PictureTurns,
  TagsApi,
  UnsavedChanges,
} from '@swarm-keeper/web-core';
import { firstValueFrom, map } from 'rxjs';
import {
  type HoldingAlbum,
  AlbumStore,
  DRAFT,
  type FilterQuery,
  PhotoFacesStore,
  TimelineStore,
  ViewerStore,
  placeLine,
} from '../data-access';
import {
  FaceFrames,
  InfoPanel,
  LeaveDescriptionDialog,
  PhotoDescription,
  PhotoPeople,
  PhotoTags,
} from '../ui';
import { AddToAlbum } from './add-to-album';
import { HidePhotos } from './hide-photos';
import { FaceAnswers } from './face-answers';
import { FavoriteStar } from './favorite-star';
import { PhotoPlacing } from './photo-placing';
import { PhotoTagging } from './photo-tagging';

/** Keys the viewer answers to, besides F and R on any keyboard layout, unless a field or a playing video has focus. */
const KEYS = new Set([
  ...['ArrowLeft', 'ArrowRight', 'Escape', 'i', 'I', 'Delete'],
  // + is over = on many keyboards.
  ...['+', '=', '-', '0'],
]);
/** The trash snack-bar, with its Undo, stays this long (as on the timeline). */
const UNDO_MS = 8000;
/** How close the map looks at the place of a photo: the streets around. */
const ON_MAP_ZOOM = 14;
/** An album has no filter. */
const NO_QUERY: FilterQuery = {};

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.trash.moved, gallery.trash.undo, gallery.trash.failed, gallery.trash.restoreFailed)
 * t(gallery.visibility.shared, gallery.visibility.hidden, gallery.visibility.failed)
 * t(gallery.viewer.description.failed, gallery.viewer.turnFailed, gallery.retry)
 * t(gallery.album.removed, gallery.album.failed, gallery.album.coverChanged)
 * t(gallery.documents.moved, gallery.documents.open, gallery.documents.failed, gallery.documents.undoFailed)
 */

/**
 * `/photos/:id`: one photo or video full screen over the timeline, which stays rendered (and
 * scrolled) beneath. Arrows, ← →, and a swipe page through the timeline's order; paging replaces
 * the URL, so Back leaves the viewer. Esc or close returns to the timeline. A photo can be
 * enlarged (`PhotoZoom`): then a drag moves it, and Esc shows it whole first.
 *
 * Under `/albums/:albumId/photos/:id` the same viewer pages through the album instead, over the
 * album page, and offers Remove from album and Make cover. Under `/map/photos/:id` it lies over
 * the map and pages through the open place.
 */
@Component({
  selector: 'sk-viewer-page',
  imports: [
    FaceFrames,
    InfoPanel,
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    MediaView,
    PhotoDescription,
    PhotoPeople,
    PhotoTags,
    StageGestures,
    TranslocoPipe,
    MatTooltipModule,
  ],
  templateUrl: './viewer.page.html',
  // The viewer is dark in both themes: its tooltips take the viewer's colors (styles.scss).
  providers: [
    FaceAnswers,
    PhotoZoom,
    {
      provide: MAT_TOOLTIP_DEFAULT_OPTIONS,
      useValue: { tooltipClass: 'sk-viewer-tooltip', showDelay: 300 },
    },
  ],
  styleUrl: './viewer.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'key($event)', '(window:beforeunload)': 'warn($event)' },
})
export class ViewerPage implements MayLeave {
  protected readonly store = inject(ViewerStore);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  protected readonly lang = inject(AppearanceService).lang;
  private readonly snackBar = inject(MatSnackBar);
  private readonly actions = inject(ActionSnackBar);
  private readonly transloco = inject(TranslocoService);
  private readonly adder = inject(AddToAlbum);
  private readonly hider = inject(HidePhotos);
  private readonly favorites = inject(FavoriteStar);
  private readonly auth = inject(AuthService);
  /** Nobody else is in the family: nothing here speaks of private and family. */
  protected readonly personal = this.auth.personal;
  /** The caller decides who sees it, and there is somebody to show it to. */
  protected readonly canChangeVisibility = computed(
    () => !this.personal() && this.store.details()?.canChangeVisibility === true,
  );
  protected readonly canAddToAlbum = computed(() =>
    this.auth.permissions().includes('album:create'),
  );
  /** The timeline beneath (the viewer is its child route): a deleted tile leaves it at once. */
  private readonly timeline = inject(TimelineStore, { optional: true });
  /** The album the viewer pages through (its route's parent), or null on the timeline. */
  private readonly albumId =
    inject(ActivatedRoute).parent?.snapshot.paramMap.get('albumId') ?? null;
  /** The page beneath that is neither an album nor the timeline. */
  private readonly overMap = inject(ActivatedRoute).parent?.routeConfig?.path === 'map';
  /** The album page beneath, when there is one. */
  private readonly album = this.albumId ? inject(AlbumStore, { optional: true }) : null;
  /** The caller's own photo, in the timeline (an album keeps its own actions). */
  protected readonly canMakeDocument = computed(() => {
    const details = this.store.details();
    return !this.albumId && details?.kind === 'photo' && details.canChangeVisibility;
  });
  /** Make cover: the caller may edit the album and the photo is not its cover already. */
  protected readonly canMakeCover = computed(() => {
    const actions = this.store.albumActions();
    return !!actions && !actions.isCover && this.album?.album()?.canEdit === true;
  });
  private removing = false;
  /** Cleared when the viewer closes: an Undo then restores without pulling the user back. */
  private alive = true;

  /** Opened from a tile: closing goes back in history, so the page beneath keeps its place. */
  private readonly fromTile = this.openedFromTile();
  private readonly id = toSignal(
    inject(ActivatedRoute).paramMap.pipe(map((params) => params.get('id') ?? '')),
    { requireSync: true },
  );
  protected readonly faces = inject(PhotoFacesStore);
  protected readonly answers = inject(FaceAnswers);
  protected readonly zoom = inject(PhotoZoom);
  private readonly people = viewChild(PhotoPeople);
  private readonly tags = viewChild(PhotoTags);
  protected readonly draft = DRAFT;
  /** The photo whose people are shown: with Information open, and once it has its previews. */
  protected readonly peopled = computed(() => {
    const details = this.store.details();
    if (!this.store.panelOpen() || details?.kind !== 'photo') return null;
    return details.width && details.height ? details.id : null;
  });
  private readonly mediaView = viewChild(MediaView);
  /** The stage has a photo or waits for one: a pinch is not for the page. */
  protected readonly photoStage = computed(() => {
    const status = this.store.status();
    return status !== 'missing' && status !== 'error' && this.media()?.kind !== 'video';
  });
  /** The picture their frames lie on: as shown, and not before it is. */
  protected readonly picture = computed(() =>
    this.peopled() && !this.turning() ? (this.mediaView()?.shown() ?? null) : null,
  );
  protected readonly canMark = computed(() => this.auth.permissions().includes('face:name'));
  /** The selected face can go on its person's card: the caller may edit it, and it has another. */
  protected readonly canUse = computed(() => {
    const face = this.faces.faces().find(({ id }) => id === this.faces.selected());
    if (face?.state !== 'named') return false;
    const person = this.faces.people().find(({ id }) => id === face.person?.id);
    if (!person || person.faceId === face.id) return false;
    return (
      this.auth.permissions().includes('asset:create') || person.userId === this.auth.user()?.id
    );
  });
  private readonly tagsApi = inject(TagsApi);
  private readonly tagging = inject(PhotoTagging);
  private readonly placing = inject(PhotoPlacing);
  private readonly questions = inject(MatDialog);
  /** The description being typed; null: it is not being edited. */
  protected readonly description = signal<string | null>(null);
  /** The description on its way to the server: whether it got there. */
  protected readonly saving = signal<Promise<void> | null>(null);
  /** The question whether to lose it, while it is open. */
  private asking: Promise<boolean> | null = null;
  protected readonly tagsInUse = signal<readonly string[]>([]);
  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');
  /** A step asked for while the neighbours were loading: taken as soon as they arrive. */
  private pending: 'previous' | 'next' | null = null;
  /** A step's navigation is under way: the store still holds the asset being left. */
  private navigating = false;

  /** The date as shot, without its offset (shown beside it); else the file name. */
  protected readonly title = computed(() => {
    const details = this.store.details();
    if (!details) return '';
    return details.takenAt
      ? formatTaken({ local: details.takenAt.local, offset: null }, this.lang())
      : details.originalName;
  });
  protected readonly offset = computed(() => {
    const offset = this.store.details()?.takenAt?.offset;
    return offset === null || offset === undefined ? null : formatOffset(offset);
  });
  protected readonly media = computed<MediaItem | null>(() => {
    const details = this.store.details();
    if (!details) return null;
    const date = details.takenAt ? formatTaken(details.takenAt, this.lang(), 'medium') : null;
    return {
      id: details.id,
      kind: details.kind,
      video: details.video,
      label: date ? `${details.originalName}, ${date}` : details.originalName,
      pictureVersion: details.edits.pictureVersion,
    };
  });
  /** Where it was taken. The map opens there, whatever is searched for or filtered here. */
  protected readonly place = computed(() => {
    const place = this.store.details()?.place;
    if (!place) return null;
    const at = [place.latitude, place.longitude].map((degrees) => +degrees.toFixed(4));
    return {
      text: placeLine(place, this.lang()),
      params: { near: place.cell, view: [ON_MAP_ZOOM, ...at].join('/') },
      byHand: place.byHand,
    };
  });
  /** What Download gives: the picture as shown, at full size. */
  protected readonly file = computed(() =>
    pictureUrl(this.id(), 'file', this.store.details()?.edits.pictureVersion ?? 0),
  );
  /** The uploaded file, when that is another one. */
  protected readonly original = computed(() =>
    this.store.details()?.edits.turn ? `/api/v1/assets/${this.id()}/original` : null,
  );
  private readonly turns = inject(PictureTurns);
  /** A photo with its preview, for whoever may describe it. */
  protected readonly canTurn = computed(() => {
    const details = this.store.details();
    return details?.kind === 'photo' && details.canDescribe && details.width !== null;
  });
  /** Degrees the photo is turned by on the screen, until its turned copy is there. */
  protected readonly angle = computed(() => this.turns.angle(this.id()));
  protected readonly turning = computed(() => this.angle() > 0 || this.turns.busy(this.id()));

  constructor() {
    this.answers.list = this.people;
    inject(UnsavedChanges).hold(this);
    this.store.setAlbum(this.albumId);
    effect(() => {
      const id = this.id();
      const query = (this.albumId ? null : this.timeline?.query()) ?? NO_QUERY;
      untracked(() => {
        this.description.set(null);
        this.store.setFilter(query);
        void this.store.show(id);
      });
    });
    effect(() => {
      const id = this.peopled();
      untracked(() => void this.faces.show(id));
    });
    effect(() => {
      const details = this.store.details();
      if (details?.kind !== 'photo') return this.zoom.photo.set(null);
      const { id, mime, width, height, edits } = details;
      this.zoom.photo.set({ id, mime, width, height, pictureVersion: edits.pictureVersion });
    });
    effect(() => this.zoom.picture.set(this.mediaView()?.shown() ?? null));
    effect(() => this.zoom.turning.set(this.turning()));
    // Asked for earlier, or by somebody else.
    effect(() => {
      const details = this.store.details();
      if (details?.kind === 'photo') {
        untracked(() => this.turns.follow(details.id, details.edits));
      }
    });
    // The turn of a photo that is left is not lost.
    effect((onCleanup) => {
      const id = this.id();
      onCleanup(() => this.turns.flush(id));
    });
    this.turns.onFailed((id) => {
      this.snackBar
        .open(this.text('gallery.viewer.turnFailed'), this.text('gallery.retry'), {
          duration: UNDO_MS,
        })
        .onAction()
        .subscribe(() => this.turns.retry(id));
    });
    // Chosen in Information, a face may be out of sight.
    effect(() => {
      const id = this.faces.selected();
      untracked(() => {
        const face = this.faces.faces().find((one) => one.id === id);
        if (face) this.zoom.bringIn(face);
      });
    });
    effect(() => {
      const neighbors = this.store.neighbors();
      const status = this.store.status();
      if (this.pending === null) return;
      if (status === 'missing' || status === 'error') {
        this.pending = null;
        return;
      }
      if (neighbors === null) return;
      const step = this.pending;
      this.pending = null;
      untracked(() => (step === 'previous' ? this.previous() : this.next()));
    });
    // The page beneath must not scroll under the viewer.
    const root = document.documentElement;
    root.style.overflow = 'hidden';
    // The room kept for the scrollbar (scrollbar-gutter) shows the root: dark, like the viewer.
    root.style.background = 'var(--viewer-bg)';
    inject(DestroyRef).onDestroy(() => {
      this.alive = false;
      this.faces.leave();
      root.style.overflow = '';
      root.style.background = '';
      const shown = this.store.landing();
      if (!shown) return;
      // The page beneath goes back to what was shown last. The timeline may have to load it.
      if (this.timeline && !this.albumId) {
        void this.timeline.reveal(shown);
        return;
      }
      const href = this.path(shown).join('/');
      setTimeout(() =>
        document.querySelector<HTMLElement>(`a[data-test="photo-link"][href="${href}"]`)?.focus(),
      );
    });
    afterNextRender(() => this.dialog()?.nativeElement.focus());
  }

  protected zoomIn(): void {
    this.zoom.scaleBy(ZOOM_STEP);
  }

  protected zoomOut(): void {
    this.zoom.scaleBy(1 / ZOOM_STEP);
  }

  /** 90° clockwise, for everyone who sees the photo. */
  protected turn(): void {
    const details = this.store.details();
    if (!details || details.id !== this.id() || !this.canTurn()) return;
    this.faces.cancel();
    this.zoom.reset();
    this.turns.press(details.id, details.edits);
  }

  protected previous(): void {
    this.step('previous', this.store.previousId());
  }

  protected next(): void {
    this.step('next', this.store.nextId());
  }

  private openedFromTile(): boolean {
    // Opened from another page (People), the viewer is made when the navigation is over: the
    // outlet comes with the page beneath. The entry in history still has the state.
    const state =
      this.router.currentNavigation()?.extras.state ??
      (this.location.getState() as Record<string, unknown> | null);
    return state?.['fromTimeline'] === true || state?.['fromAlbum'] === true;
  }

  /** The text in the field is not what the photo has. */
  private changed(): boolean {
    const details = this.store.details();
    const typed = this.description();
    return details !== null && typed !== null && (typed.trim() || null) !== details.description;
  }

  /** Whether what is being typed is saved or may be lost: asks, and drops it on yes. */
  async mayLeave(): Promise<boolean> {
    await this.saving();
    if (!this.changed()) return true;
    this.asking ??= firstValueFrom(this.questions.open(LeaveDescriptionDialog).afterClosed()).then(
      (leave) => leave === true,
    );
    const leave = await this.asking;
    this.asking = null;
    if (leave) this.description.set(null);
    return leave;
  }

  protected warn(event: Event): void {
    if (this.changed()) event.preventDefault();
  }

  /** Escape in the description's field. */
  protected async leaveOff(): Promise<void> {
    if (await this.mayLeave()) this.description.set(null);
  }

  protected describe(text: string | null): void {
    const details = this.store.details();
    if (!details || this.saving()) return;
    if (text === details.description) this.description.set(null);
    else this.saving.set(this.save(details.id, text).finally(() => this.saving.set(null)));
  }

  /** The text stays in the field until it is saved. */
  private async save(id: string, text: string | null): Promise<void> {
    try {
      await this.store.describe(id, text);
      this.description.set(null);
    } catch {
      this.say(this.text('gallery.viewer.description.failed'));
    }
  }

  /** The tags to suggest, as they are now. */
  protected async readTags(): Promise<void> {
    const { tags } = await this.tagsApi.list().catch(() => ({ tags: [] }));
    this.tagsInUse.set(tags.map(({ name }) => name));
  }

  /** What was typed is not lost when it cannot be saved. */
  protected async tag(name: string): Promise<void> {
    const id = this.store.details()?.id;
    if (!id || (await this.tagging.one(id, { add: [name], remove: [] }, false))) return;
    if (this.store.details()?.id === id) this.tags()?.giveBack(name);
  }

  /** Under a filter by the tag, the photo is gone from the timeline beneath: an Undo is offered. */
  protected untag(name: string): void {
    const id = this.store.details()?.id;
    const leaves = this.store.query().tag?.some((tag) => sameTag(tag, name)) === true;
    if (id) void this.tagging.one(id, { add: [], remove: [name] }, leaves);
  }

  /** The photo stays on the screen, though it may have left the filter with its old place. */
  protected givePlace(): void {
    const details = this.store.details();
    if (!details) return;
    const { id, place } = details;
    // What it has is read first, and meanwhile one can page on or close.
    void this.placing.open([id], place, () => this.alive && this.id() === id);
  }

  protected async close(): Promise<void> {
    // Asked here and not on the way: going back in history cannot be taken back cleanly.
    if (!(await this.mayLeave())) return;
    if (this.fromTile) this.location.back();
    else if (this.albumId) void this.router.navigateByUrl(`/albums/${this.albumId}`);
    // The filter of the timeline or the map is in the address, and stays there.
    else {
      void this.router.navigate([this.overMap ? '/map' : '/'], {
        queryParamsHandling: 'preserve',
      });
    }
  }

  protected retry(): void {
    void this.store.show(this.id());
  }

  protected key(event: KeyboardEvent): void {
    const star = event.code === 'KeyF';
    const turn = event.code === 'KeyR';
    if (!(star || turn || KEYS.has(event.key)) || event.altKey || event.ctrlKey || event.metaKey)
      return;
    const target = event.target instanceof Element ? event.target : null;
    // An open list has taken Escape before it gets here.
    if (event.key === 'Escape' && this.answers.leaveOff()) {
      event.preventDefault();
      return;
    }
    if (this.faces.engaged()) return;
    // A dialog or a menu over the viewer has its own keys.
    const over = target?.closest('[role="dialog"], [role="alertdialog"], [role="menu"]');
    if (over && over !== this.dialog()?.nativeElement) return;
    if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
    // A focused video seeks with the arrows.
    if (target?.closest('video') && event.key.startsWith('Arrow')) return;
    // Among the faces or the tags it could be meant for one of them.
    const among = 'sk-face-frames, sk-photo-people, sk-photo-tags';
    if (event.key === 'Delete' && target?.closest(among)) return;
    event.preventDefault();
    if (star) {
      if (!event.repeat) this.star();
    } else if (turn) {
      if (!event.repeat) this.turn();
    } else if (event.key === 'ArrowLeft') this.previous();
    else if (event.key === 'ArrowRight') this.next();
    else if (event.key === '+' || event.key === '=') this.zoomIn();
    else if (event.key === '-') this.zoomOut();
    else if (event.key === '0') this.zoom.reset();
    else if (event.key === 'Escape') {
      if (!this.zoom.reset()) void this.close();
    } else if (event.key === 'Delete') void this.remove();
    else this.store.togglePanel();
  }

  /**
   * Marks the shown photo as a favorite, or takes the mark off. Under the Favorites condition it
   * stays on the screen, and an Undo is offered: on the timeline beneath it is gone.
   */
  protected star(): void {
    const details = this.store.details();
    if (!details || details.id !== this.id()) return;
    const favorite = !details.favorite;
    const leaves = !favorite && this.store.query().favorite === true;
    void this.favorites.set([details.id], favorite, leaves);
  }

  /**
   * Shows the asset to the family or makes it private, with an Undo; the page beneath follows. One
   * that leaves the very album it is shown in makes way for the next one.
   */
  protected async changeVisibility(visibility: 'private' | 'family'): Promise<void> {
    const id = this.store.id();
    if (!id || this.removing) return;
    this.removing = true;
    try {
      const left = visibility === 'private' ? await this.hider.ask([id]) : [];
      if (!left) return;
      const leaves = this.fromHere(left) && this.id() === id;
      if (leaves && !(await this.mayLeave())) return;
      const next = this.store.nextId() ?? this.store.previousId();
      const changed = await this.applyVisibility([id], visibility, left.length > 0);
      if (changed.length === 0) return;
      const key =
        visibility === 'family' ? 'gallery.visibility.shared' : 'gallery.visibility.hidden';
      const undo = this.hider.canPutBack(left) ? this.text('gallery.trash.undo') : undefined;
      // Undo reverts the asset that changed, even when the viewer has paged on since.
      this.snackBar
        .open(this.text(key, { count: 1 }), undo, { duration: UNDO_MS })
        .onAction()
        .subscribe(() => {
          const undone =
            visibility === 'family'
              ? this.applyVisibility(changed, 'private', true)
              : this.showAgain(id, left);
          undone.catch(() => this.say(this.text('gallery.visibility.failed')));
        });
      if (!leaves || this.id() !== id) return;
      if (next) this.go(next);
      else void this.close();
    } catch {
      this.say(this.text('gallery.visibility.failed'));
    } finally {
      this.removing = false;
    }
  }

  /** The album the viewer pages through is one of these. */
  private fromHere(albums: readonly HoldingAlbum[]): boolean {
    return albums.some((album) => album.id === this.albumId);
  }

  /** Undoes hiding: the family sees it again, in the albums it has left too. */
  private async showAgain(id: string, left: readonly HoldingAlbum[]): Promise<void> {
    await this.applyVisibility([id], 'family', false);
    await this.hider.putBack(left, [id]);
    if (!this.fromHere(left)) return;
    void this.album?.reload();
    if (this.alive) void this.open(id);
  }

  /** The ids whose visibility changed; the page beneath follows. */
  private async applyVisibility(
    ids: readonly string[],
    visibility: 'private' | 'family',
    leaveAlbums: boolean,
  ): Promise<string[]> {
    const changed = await this.store.setVisibility(visibility, ids, leaveAlbums);
    if (changed.length > 0) {
      if (this.album) this.album.patchVisibility(changed, visibility);
      else this.timeline?.patchVisibility(changed, visibility);
    }
    return changed;
  }

  /** Moves the shown asset to the trash and shows the next one (or the previous, or none). */
  protected async remove(): Promise<void> {
    if (!this.store.details()?.canDelete || !(await this.mayLeave())) return;
    const details = this.store.details();
    if (!details?.canDelete || this.removing || this.store.id() !== this.id()) return;
    const id = details.id;
    const next = this.store.nextId() ?? this.store.previousId();
    this.removing = true;
    try {
      await this.store.remove();
    } catch {
      this.snackBar.open(this.text('gallery.trash.failed'), undefined, {
        duration: UNDO_MS,
      });
      return;
    } finally {
      this.removing = false;
    }
    if (this.album) void this.album.drop([id]);
    else {
      this.timeline?.removeLocally([id]);
      void this.timeline?.refreshSummary();
    }
    this.snackBar
      .open(this.text('gallery.trash.moved', { count: 1 }), this.text('gallery.trash.undo'), {
        duration: UNDO_MS,
      })
      .onAction()
      .subscribe(() => void this.undo(id));
    if (next) this.go(next);
    else void this.close();
  }

  /** Makes the shown photo a document and shows the next one (or the previous, or none). */
  protected async makeDocument(): Promise<void> {
    if (!this.canMakeDocument() || !(await this.mayLeave()) || this.removing) return;
    const id = this.store.id();
    if (!id || id !== this.id()) return;
    const next = this.store.nextId() ?? this.store.previousId();
    this.removing = true;
    try {
      await this.store.makeDocument();
    } catch {
      this.say(this.text('gallery.documents.failed'));
      return;
    } finally {
      this.removing = false;
    }
    this.timeline?.removeLocally([id]);
    void this.timeline?.refreshSummary();
    this.actions
      .open(
        this.text('gallery.documents.moved', { count: 1 }),
        [this.text('gallery.trash.undo'), this.text('gallery.documents.open')],
        { duration: UNDO_MS },
      )
      .subscribe((index) => {
        if (index === 0) void this.undoDocument(id);
        else void this.router.navigateByUrl(`/documents/${id}`);
      });
    if (next) this.go(next);
    else void this.close();
  }

  private async undoDocument(id: string): Promise<void> {
    try {
      await this.store.makePhoto(id);
    } catch {
      this.say(this.text('gallery.documents.undoFailed'));
      return;
    }
    void this.timeline?.load();
    if (this.alive) void this.open(id);
  }

  /** Adds the shown photo to an album; shown to the family on the way, it flips here too. */
  protected async addToAlbum(): Promise<void> {
    const details = this.store.details();
    if (!details) return;
    const ownPrivate = details.canChangeVisibility && details.visibility === 'private';
    const outcome = await this.adder.run([{ id: details.id, ownPrivate }]);
    if (!outcome || outcome.shared.length === 0) return;
    this.store.patchVisibility(outcome.shared, 'family');
    if (this.album) this.album.patchVisibility(outcome.shared, 'family');
    else this.timeline?.patchVisibility(outcome.shared, 'family');
  }

  /** Takes the shown photo out of the album and shows the next one (or the previous, or none). */
  protected async removeFromAlbum(): Promise<void> {
    if (!this.store.albumActions()?.canRemove || !(await this.mayLeave()) || this.removing) return;
    const id = this.store.id();
    if (!id || id !== this.id()) return;
    const next = this.store.nextId() ?? this.store.previousId();
    this.removing = true;
    try {
      await this.store.removeFromAlbum();
    } catch {
      this.say(this.text('gallery.album.failed'));
      return;
    } finally {
      this.removing = false;
    }
    void this.album?.drop([id]);
    this.say(this.text('gallery.album.removed', { count: 1 }));
    if (next) this.go(next);
    else void this.close();
  }

  protected async makeCover(): Promise<void> {
    try {
      await this.store.makeCover();
    } catch {
      this.say(this.text('gallery.album.failed'));
      return;
    }
    void this.album?.reloadAlbum();
    this.say(this.text('gallery.album.coverChanged'));
  }

  private say(message: string): void {
    this.snackBar.open(message, undefined, { duration: UNDO_MS });
  }

  /** The viewer's route for `id`: under the album, the map, or the timeline. */
  private path(id: string): string[] {
    if (this.albumId) return ['/albums', this.albumId, 'photos', id];
    return [this.overMap ? '/map/photos' : '/photos', id];
  }

  /** A scoped key for the snack-bar; the keys are listed at the top for transloco-keys-manager. */
  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }

  private async undo(id: string): Promise<void> {
    try {
      await this.store.restore(id);
    } catch {
      this.snackBar.open(this.text('gallery.trash.restoreFailed'), undefined, {
        duration: UNDO_MS,
      });
      return;
    }
    if (this.album) void this.album.reload();
    else void this.timeline?.load();
    if (this.alive) void this.open(id);
  }

  /** Pages to `id`; with the neighbours still loading, remembers the step instead of losing it. */
  private step(direction: 'previous' | 'next', id: string | null): void {
    const settling =
      this.navigating ||
      this.store.id() !== this.id() ||
      (this.store.neighbors() === null &&
        this.store.status() !== 'missing' &&
        this.store.status() !== 'error');
    if (settling) this.pending = direction;
    else if (id) this.go(id);
  }

  private go(id: string): void {
    this.navigating = true;
    void this.open(id)
      .then((went) => {
        // Stayed for the text being typed: a step asked for meanwhile is not taken later.
        if (went === false) this.pending = null;
      })
      .finally(() => (this.navigating = false));
  }

  /** Shows `id` in place of this photo, under the same filter. */
  private open(id: string): Promise<boolean> {
    return this.router.navigate(this.path(id), {
      replaceUrl: true,
      queryParamsHandling: 'preserve',
    });
  }
}
