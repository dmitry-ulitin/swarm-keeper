import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { PICTURE_SOURCE } from './picture-url';

/** What a tile shows; the timeline item fits it. */
export interface TileView {
  id: string;
  kind: 'photo' | 'video' | 'document';
  status: 'processing' | 'ready' | 'failed';
  durationMs: number | null;
  takenAt: { local: string; offset: number | null } | null;
  /** Stands in the label for a time of taking that is not known. */
  sortAt?: string;
  /** Without one the label says what it is: a guest is told no file names. */
  originalName?: string;
  /** Changes with its picture. */
  pictureVersion: number;
  /** `private`: only its owner sees it, so the tile carries a lock (see `locks`). */
  visibility?: 'private' | 'family';
  /** The caller's own favorite: the tile carries a star. */
  favorite?: boolean;
}

/** `m:ss`, or `h:mm:ss` from an hour up. */
export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * A timeline tile (docs/design/components/PhotoTile): the thumbnail from its stable URL, a
 * processing state, a video's duration, and a type icon when there is no preview. A selectable
 * tile shows a check ring: on hover, or always while the page is selecting. A favorite carries a
 * star; a private one a lock, which shows like the ring and leaves the photo alone otherwise. Where
 * they can be pressed, an outlined one shows on hover, and a press on either changes the mark.
 * While selecting the same marks only tell the state: a closed or an open lock, a filled or an
 * empty star.
 */
@Component({
  selector: 'sk-photo-tile',
  imports: [MatIconModule, TranslocoPipe],
  templateUrl: './photo-tile.html',
  styleUrl: './photo-tile.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.selectable]': 'selectable()',
    '[class.selected]': 'selectable() && selected()',
    '[class.selecting]': 'selectable() && selecting()',
    '[attr.aria-selected]': 'selectable() ? selected() : null',
  },
})
export class PhotoTile {
  private readonly pictures = inject(PICTURE_SOURCE);
  readonly item = input.required<TileView>();
  /** The interface language, for the date in the label. */
  readonly lang = input('en');
  /** The height of the tile's row in px: a tall one takes the bigger thumb. */
  readonly rowHeight = input(0);
  /** Shows the check ring that toggles the tile in or out of a selection. */
  readonly selectable = input(false);
  readonly selected = input(false);
  /** Something on the page is selected: the ring stays visible on every tile. */
  readonly selecting = input(false);
  /** The `tabindex` of the ring: tiles are one tab stop together (`TileKeys`). */
  readonly checkTab = input<0 | -1>(-1);
  /** Private items carry a lock: off where nobody else is in the family, and it tells nothing. */
  readonly locks = input(true);
  protected readonly locked = computed(() => this.locks() && this.item().visibility === 'private');
  /** The star can be pressed; while the page is selecting it only shows, filled or empty. */
  readonly starrable = input(false);
  /** The star was pressed. */
  readonly starred = output<void>();
  /**
   * The lock can be pressed: the caller may change who sees it. While the page is selecting it only
   * shows, closed or open.
   */
  readonly lockable = input(false);
  /** The lock was pressed. */
  readonly lockPressed = output<void>();
  /** The check ring was pressed. */
  readonly toggled = output<void>();

  /** The ring sits inside the tile's link: a press toggles the tile and never opens it. */
  protected onCheck(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.toggled.emit();
  }

  /** While the page is selecting a press on the tile selects it: the marks are only marks then. */
  private readonly pressable = computed(() => !(this.selectable() && this.selecting()));
  protected readonly canStar = computed(() => this.starrable() && this.pressable());
  /** The caller may change who sees it: its lock shows open too. */
  protected readonly hasLock = computed(
    () => this.locks() && this.lockable() && this.item().visibility !== undefined,
  );
  protected readonly canLock = computed(() => this.hasLock() && this.pressable());

  protected onStar(event: Event): void {
    if (this.pressed(event)) this.starred.emit();
  }

  protected onLock(event: Event): void {
    if (this.pressed(event)) this.lockPressed.emit();
  }

  /**
   * Like the ring's: it never opens the tile. But a finger does not press a mark, even where the
   * main pointer is a mouse (a laptop with a touch screen): its tap goes on to the link.
   */
  private pressed(event: Event): boolean {
    if ((event as PointerEvent).pointerType === 'touch') return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  /** The thumb failed to load (a video before A4, a broken preview): show the type icon. */
  protected readonly broken = linkedSignal({
    source: () => this.thumb(256),
    computation: () => false,
  });

  private thumb(size: 256 | 512): string {
    return this.pictures.picture(this.item().id, 'thumb', this.item().pictureVersion, size);
  }
  /** Thumbs are 256 or 512px tall: a taller row needs the big one on every screen. */
  private readonly big = computed(() => this.rowHeight() > 256);
  protected readonly src = computed(() => this.thumb(this.big() ? 512 : 256));
  protected readonly srcset = computed(() =>
    this.big() ? null : `${this.thumb(256)} 1x, ${this.thumb(512)} 2x`,
  );
  /** The date in the label, if there is one: written out where there is no file name. */
  protected readonly date = computed(() => {
    const local = this.item().takenAt?.local ?? this.item().sortAt;
    if (!local) return null;
    return new Intl.DateTimeFormat(this.lang(), {
      dateStyle: this.item().originalName ? 'medium' : 'long',
      timeZone: 'UTC',
    }).format(new Date(`${local}Z`));
  });
  /** Shown when there is no thumbnail. */
  protected readonly icon = computed(
    () => ({ photo: 'image', video: 'movie', document: 'description' })[this.item().kind],
  );
  protected readonly duration = computed(() => {
    const ms = this.item().durationMs;
    return this.item().kind === 'video' && ms !== null ? formatDuration(ms) : null;
  });
}
