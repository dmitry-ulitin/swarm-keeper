import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';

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

  protected readonly broken = linkedSignal({
    source: () => this.item().id,
    computation: () => false,
  });
  protected readonly preview = computed(() => `/api/v1/assets/${this.item().id}/preview`);
  protected readonly video = computed(() => `/api/v1/assets/${this.item().id}/video`);
  protected readonly videoStatus = computed(() => this.item().video?.status ?? 'processing');
}
