import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';

/** What a tile shows; the timeline item fits it. */
export interface TileView {
  id: string;
  kind: 'photo' | 'video';
  status: 'processing' | 'ready' | 'failed';
  durationMs: number | null;
  takenAt: { local: string; offset: number | null } | null;
  sortAt: string;
  originalName: string;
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
 * processing state, a video's duration, and a type icon when there is no preview.
 */
@Component({
  selector: 'sk-photo-tile',
  imports: [MatIconModule, TranslocoPipe],
  templateUrl: './photo-tile.html',
  styleUrl: './photo-tile.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhotoTile {
  readonly item = input.required<TileView>();
  /** The interface language, for the date in the label. */
  readonly lang = input('en');

  /** The thumb failed to load (a video before A4, a broken preview): show the type icon. */
  protected readonly broken = linkedSignal({
    source: () => this.item().id,
    computation: () => false,
  });

  protected readonly thumb = computed(() => `/api/v1/assets/${this.item().id}/thumb`);
  protected readonly srcset = computed(
    () => `${this.thumb()}?size=256 1x, ${this.thumb()}?size=512 2x`,
  );
  protected readonly label = computed(() => {
    const local = this.item().takenAt?.local ?? this.item().sortAt;
    const date = new Intl.DateTimeFormat(this.lang(), {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }).format(new Date(`${local}Z`));
    return `${this.item().originalName}, ${date}`;
  });
  protected readonly duration = computed(() => {
    const ms = this.item().durationMs;
    return this.item().kind === 'video' && ms !== null ? formatDuration(ms) : null;
  });
}
