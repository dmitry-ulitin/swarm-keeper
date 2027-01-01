import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { PICTURE_SOURCE } from '../tiles/picture-url';
import type { Place, Size } from './picture-geometry';
import { turnScale } from './zoom-geometry';

/** What the viewer shows for one asset: a photo, or a video in its rendition's state. */
export interface MediaItem {
  id: string;
  kind: 'photo' | 'video';
  video: { status: 'processing' | 'ready' | 'failed' } | null;
  /** The accessible name of the image: the file name and date. */
  label: string;
  /** Changes with its picture. */
  pictureVersion: number;
}

/**
 * The photo's preview fitted to the stage, or the video: playable once its 720p rendition is
 * ready, otherwise its poster with a note. A preview that fails to load shows the type icon.
 *
 * An enlarged photo lies at a `place`, and its `original` takes over from the preview once it can
 * be shown.
 */
@Component({
  selector: 'sk-media-view',
  imports: [MatIconModule, TranslocoPipe],
  templateUrl: './media-view.html',
  styleUrl: './media-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MediaView {
  private readonly pictures = inject(PICTURE_SOURCE);
  readonly item = input.required<MediaItem>();
  /** Where the photo lies in the stage; null: whole. */
  readonly place = input<Place | null>(null);
  /** The room it is fitted into. */
  readonly stage = input<Size>({ width: 0, height: 0 });
  /** Degrees it is turned by on the screen, until the turned picture is there. */
  readonly angle = input(0);
  /** The URL of the original, once it is wanted. */
  readonly original = input<string | null>(null);
  /** It does not load, or the browser cannot show it. */
  readonly originalFailed = output<string>();

  // Both are of one preview, and stay while the item changes in other ways: a star or a new label
  // runs the computation too, and the image does not load again.
  // That of a video still being processed may come later: a broken one is asked for again when the
  // video was read anew, and only then is `video` another object.
  protected readonly broken = linkedSignal<
    Pick<MediaItem, 'id' | 'video' | 'pictureVersion'>,
    boolean
  >({
    source: () => this.item(),
    computation: ({ id, video, pictureVersion }, before) =>
      before?.source.id === id &&
      before.source.video === video &&
      before.source.pictureVersion === pictureVersion &&
      before.value,
  });
  /**
   * The size of the preview shown, once it is known. Its proportions may be others than the
   * original's: a RAW is shown by the picture the camera put in it.
   */
  readonly shown = linkedSignal<string, Size | null>({
    source: () => this.preview(),
    computation: (url, before) => (before?.source === url ? before.value : null),
  });
  /** The original that was loaded and decoded. */
  private readonly decoded = signal<string | null>(null);
  protected readonly sharp = computed(
    () => this.original() !== null && this.decoded() === this.original(),
  );
  protected readonly preview = computed(() =>
    this.pictures.picture(this.item().id, 'preview', this.item().pictureVersion),
  );
  protected readonly turned = computed(() => {
    const [angle, picture] = [this.angle(), this.shown()];
    if (angle === 0) return null;
    const scale = picture ? turnScale(this.stage(), picture, angle) : 1;
    return `rotate(${angle}deg) scale(${scale})`;
  });
  protected readonly video = computed(() => this.pictures.video(this.item().id));
  protected readonly videoStatus = computed(() => this.item().video?.status ?? 'processing');

  protected loaded(event: Event): void {
    const image = event.currentTarget as HTMLImageElement;
    // The one before it may still come while this one is being put in.
    if (image.getAttribute('src') !== this.preview()) return;
    this.shown.set({ width: image.naturalWidth, height: image.naturalHeight });
  }

  /** It is put over the preview when it can be painted at once: there is no gap between them. */
  protected async originalLoaded(event: Event): Promise<void> {
    const image = event.currentTarget as HTMLImageElement;
    const url = image.getAttribute('src')!;
    try {
      await image.decode?.();
    } catch {
      this.originalLost(url);
      return;
    }
    if (url === this.original()) this.decoded.set(url);
  }

  protected originalLost(url: string): void {
    // One given up for another photo is not a failure.
    if (url === this.original()) this.originalFailed.emit(url);
  }
}
