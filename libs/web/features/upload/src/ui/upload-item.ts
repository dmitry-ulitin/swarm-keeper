import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { FileSizePipe } from '@swarm-keeper/web-ui';

/**
 * Keys built from the step and error, listed for transloco-keys-manager:
 * t(upload.step.waiting, upload.step.hashing, upload.step.uploading, upload.step.verifying, upload.step.duplicate, upload.step.done)
 * t(upload.error.network, upload.error.unsupported, upload.error.tooLarge, upload.error.damaged, upload.error.unpack, upload.error.unknown)
 */

/** What one queue row shows; the upload queue's item state fits it. */
export interface UploadRowView {
  name: string;
  size: number;
  kind: 'photo' | 'video' | 'document';
  step: 'waiting' | 'hashing' | 'uploading' | 'verifying' | 'duplicate' | 'done' | 'failed';
  progress: number;
  error: string | null;
  stillProcessing: boolean;
  /** A document upload found the caller's own photo. */
  convertible: boolean;
}

/** An upload queue row (docs/design/components/UploadItem): the file, its step, one action. */
@Component({
  selector: 'sk-upload-item',
  imports: [FileSizePipe, MatButtonModule, MatIconModule, TranslocoPipe],
  templateUrl: './upload-item.html',
  styleUrl: './upload-item.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UploadItem {
  readonly item = input.required<UploadRowView>();
  /** The interface language, for file sizes. */
  readonly lang = input('en');
  readonly retry = output<void>();
  readonly makeDocument = output<void>();

  protected readonly icon = computed(
    () => ({ photo: 'image', video: 'movie', document: 'description' })[this.item().kind],
  );

  protected readonly showsProgress = computed(() =>
    ['hashing', 'uploading'].includes(this.item().step),
  );
  protected readonly percent = computed(() => Math.round(this.item().progress * 100));
  protected readonly sent = computed(() => Math.round(this.item().size * this.item().progress));
}
