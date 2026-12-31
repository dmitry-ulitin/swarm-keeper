import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { pictureUrl } from '@swarm-keeper/web-ui';
import type { FaceView } from './face-row';

export interface FacePhotoData {
  face: FaceView;
  /** The row's question, with the name if one is suggested. */
  title: string;
}

/** The photo a face was found on, with the face framed: the surroundings often tell who it is. */
@Component({
  selector: 'sk-face-photo-dialog',
  imports: [MatButtonModule, MatDialogModule, RouterLink, TranslocoPipe],
  templateUrl: './face-photo.dialog.html',
  styleUrl: './face-photo.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FacePhotoDialog {
  protected readonly data = inject<FacePhotoData>(MAT_DIALOG_DATA);
  protected readonly src = pictureUrl(
    this.data.face.assetId,
    'preview',
    this.data.face.pictureVersion,
  );
  protected readonly status = signal<'loading' | 'ready' | 'failed'>('loading');
  protected readonly frame = computed(() => {
    const { x, y, w, h } = this.data.face;
    const percent = (part: number) => `${part * 100}%`;
    return { left: percent(x), top: percent(y), width: percent(w), height: percent(h) };
  });
}
