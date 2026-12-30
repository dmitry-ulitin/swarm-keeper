import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { type Params, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { formatFileSize } from '@swarm-keeper/web-ui';
import { formatDuration } from '@swarm-keeper/web-ui';
import { cameraName, formatInstant, formatTaken } from './viewer-format';

/** What the information panel shows; the asset details fit it. */
export interface PanelDetails {
  kind: 'photo' | 'video';
  originalName: string;
  takenAt: { local: string; offset: number | null } | null;
  uploadedAt: string;
  uploadedBy: { name: string } | null;
  size: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  camera: { make: string | null; model: string | null; lens: string | null } | null;
  visibility: 'private' | 'family';
}

/**
 * The viewer's "Information": a row per known fact, beside the media or as a bottom sheet. What is
 * put into it comes first.
 */
@Component({
  selector: 'sk-info-panel',
  imports: [MatButtonModule, MatIconModule, RouterLink, TranslocoPipe],
  templateUrl: './info-panel.html',
  styleUrl: './info-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InfoPanel {
  readonly details = input.required<PanelDetails>();
  /** The interface language, for dates and sizes. */
  readonly lang = input('en');

  /** Where it was taken, and the address of that on the map; null: not known. */
  readonly place = input<{ text: string; params: Params; byHand: boolean } | null>(null);
  /** The caller may give the photo a place. */
  readonly canPlace = input(false);
  readonly placing = output<void>();
  /** Nobody else is in the family: who sees it is not said. */
  readonly personal = input(false);
  /** The caller's own, which a personal archive need not say either. */
  readonly own = input(false);

  protected readonly taken = computed(() => {
    const takenAt = this.details().takenAt;
    return takenAt ? formatTaken(takenAt, this.lang()) : null;
  });
  protected readonly camera = computed(() => {
    const camera = this.details().camera;
    if (!camera) return null;
    return { name: cameraName(camera.make, camera.model), lens: camera.lens };
  });
  /** `4032 × 3024 · 2.4 MB · 1:23`, whatever of it is known. */
  protected readonly size = computed(() => {
    const d = this.details();
    return [
      d.width && d.height ? `${d.width} × ${d.height}` : null,
      formatFileSize(d.size, this.lang()),
      d.kind === 'video' && d.durationMs !== null ? formatDuration(d.durationMs) : null,
    ]
      .filter((part) => part !== null)
      .join(' · ');
  });
  protected readonly uploadedAt = computed(() =>
    formatInstant(this.details().uploadedAt, this.lang()),
  );
}
