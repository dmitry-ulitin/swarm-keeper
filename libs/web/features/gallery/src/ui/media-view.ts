import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import type { Size } from './face-geometry';

/** What the viewer shows for one asset: a photo, or a video in its rendition's state. */
export interface MediaItem {
  id: string;
  kind: 'photo' | 'video';
  video: { status: 'processing' | 'ready' | 'failed' } | null;
  /** The accessible name of the image: the file name and date. */
  label: string;
}

/**
 * The photo's preview fitted to the stage, or the video: playable once its 720p rendition is
 * ready, otherwise its poster with a note. A preview that fails to load shows the type icon.
 */
@Component({
  selector: 'sk-media-view',
  imports: [MatIconModule, TranslocoPipe],
  templateUrl: './media-view.html',
  styleUrl: './media-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MediaView {
  readonly item = input.required<MediaItem>();

  // Both are of one preview, and stay while the item changes in other ways: a star or a new label
  // runs the computation too, and the image does not load again.
  // That of a video still being processed may come later: a broken one is asked for again when the
  // video was read anew, and only then is `video` another object.
  protected readonly broken = linkedSignal<Pick<MediaItem, 'id' | 'video'>, boolean>({
    source: () => this.item(),
    computation: ({ id, video }, before) =>
      before?.source.id === id && before.source.video === video && before.value,
  });
  /**
   * The size of the preview shown, once it is known. Its proportions may be others than the
   * original's: a RAW is shown by the picture the camera put in it.
   */
  readonly shown = linkedSignal<string, Size | null>({
    source: () => this.item().id,
    computation: (id, before) => (before?.source === id ? before.value : null),
  });
  protected readonly preview = computed(() => `/api/v1/assets/${this.item().id}/preview`);
  protected readonly video = computed(() => `/api/v1/assets/${this.item().id}/video`);
  protected readonly videoStatus = computed(() => this.item().video?.status ?? 'processing');

  protected loaded(event: Event): void {
    const image = event.currentTarget as HTMLImageElement;
    // The one before it may still come while this one is being put in.
    if (image.getAttribute('src') !== this.preview()) return;
    this.shown.set({ width: image.naturalWidth, height: image.naturalHeight });
  }
}
