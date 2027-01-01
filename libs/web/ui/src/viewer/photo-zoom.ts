import { Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import { PICTURE_SOURCE } from '../tiles/picture-url';
import type { Fractions, Place, Point, Size } from './picture-geometry';
import { WHOLE, type Zoom, bringIn, moveBy, placeAt, rangeOf, zoomAt } from './zoom-geometry';

/** The photo that is looked at. */
export interface Zoomed {
  id: string;
  mime: string;
  width: number | null;
  height: number | null;
  pictureVersion: number;
}

/** What one press of a key or a button zooms by. */
export const ZOOM_STEP = 1.5;

/** Every browser shows these. */
const SHOWN = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);
/** Safari shows these; another browser is asked once. */
const PERHAPS = new Set(['image/heic', 'image/heif']);
/** Zoomed out to less than this, it looks whole and is. */
const NEARLY_WHOLE = 1.02;

/** Whether this browser failed to show a HEIC. It is not asked again until the page is reloaded. */
@Injectable({ providedIn: 'root' })
export class HeicSupport {
  readonly failed = signal(false);
}

/**
 * How a viewer's photo is looked at (provided by its page): whole or enlarged, and where. With
 * the first zoom the original is wanted, for its detail; every photo begins whole.
 */
@Injectable()
export class PhotoZoom {
  private readonly heic = inject(HeicSupport);
  private readonly pictures = inject(PICTURE_SOURCE);
  /** Null: a video, or nothing is shown. */
  readonly photo = signal<Zoomed | null>(null);
  /** The size of its preview, once that is shown. */
  readonly picture = signal<Size | null>(null);
  readonly stage = signal<Size>({ width: 0, height: 0 });
  /** It is turned on the screen: until the turned picture is there, it is shown whole. */
  readonly turning = signal(false);

  /** By itself, so that a star or a new description does not begin the state anew. */
  private readonly file = computed(() => {
    const photo = this.photo();
    return photo && this.pictures.picture(photo.id, 'file', photo.pictureVersion);
  });
  /** Of one picture, and gone with it. */
  private readonly state = linkedSignal<
    string | null,
    { zoom: Zoom; wanted: boolean; failed: boolean }
  >({
    source: this.file,
    computation: () => ({ zoom: WHOLE, wanted: false, failed: false }),
  });

  /** The browser can show the original, as far as is known. */
  private readonly sharp = computed(() => {
    const photo = this.photo();
    if (!photo || this.state().failed) return false;
    return SHOWN.has(photo.mime) || (PERHAPS.has(photo.mime) && !this.heic.failed());
  });
  private readonly range = computed(() => {
    const [photo, picture] = [this.photo(), this.picture()];
    if (!photo || !picture || this.turning()) return null;
    const { width, height } = photo;
    const source = this.sharp() && width && height ? { width, height } : picture;
    return rangeOf(this.stage(), picture, source, window.devicePixelRatio || 1);
  });
  /** The limit may have come down since: the original failed, or the stage has grown. */
  private readonly zoom = computed<Zoom>(() => {
    if (this.turning()) return WHOLE;
    const [{ zoom }, range] = [this.state(), this.range()];
    return range && zoom.scale > range.max ? { ...zoom, scale: range.max } : zoom;
  });

  readonly zoomable = computed(() => this.range() !== null);
  readonly whole = computed(() => this.zoom().scale <= 1);
  readonly atLimit = computed(() => {
    const range = this.range();
    return range !== null && this.zoom().scale >= range.max;
  });
  /** Where the photo lies in the stage; null: whole. */
  readonly place = computed<Place | null>(() => {
    const picture = this.picture();
    return picture && !this.whole() ? placeAt(this.stage(), picture, this.zoom()) : null;
  });
  /** The URL of the file at full size, from the first zoom on. */
  readonly original = computed(() =>
    this.state().wanted && this.sharp() && !this.turning() ? this.file() : null,
  );

  /** Larger or smaller by a factor, around a point of the stage or its middle. */
  scaleBy(by: number, at?: Point): void {
    const scale = this.zoom().scale * by;
    this.scaleTo(by < 1 && scale < NEARLY_WHOLE ? 1 : scale, at);
  }

  /** From the whole photo to 100% at a point, and back from any zoom. */
  toggle(at: Point): void {
    if (!this.reset()) this.scaleTo(this.range()?.full ?? 1, at);
  }

  /** Shows the whole photo. False: it was. */
  reset(): boolean {
    if (this.whole()) return false;
    this.look(WHOLE);
    return true;
  }

  move(by: Point): void {
    const picture = this.picture();
    if (!picture || this.whole()) return;
    this.look(moveBy(this.stage(), picture, this.zoom(), by));
  }

  /** Moves an enlarged photo to a face that is out of sight. */
  bringIn(face: Fractions): void {
    const picture = this.picture();
    if (!picture || this.whole()) return;
    this.look(bringIn(this.stage(), picture, this.zoom(), face));
  }

  /** The original at `url` did not load, or could not be shown. */
  failed(url: string): void {
    const photo = this.photo();
    if (!photo || url !== this.file()) return;
    if (PERHAPS.has(photo.mime)) this.heic.failed.set(true);
    this.state.update((state) => ({ ...state, failed: true }));
  }

  private scaleTo(scale: number, at?: Point): void {
    const [picture, range, stage] = [this.picture(), this.range(), this.stage()];
    if (!picture || !range) return;
    const point = at ?? { x: stage.width / 2, y: stage.height / 2 };
    this.look(zoomAt(stage, picture, this.zoom(), scale, point, range));
  }

  private look(zoom: Zoom): void {
    this.state.update((state) => ({ ...state, zoom, wanted: state.wanted || zoom.scale > 1 }));
  }
}
