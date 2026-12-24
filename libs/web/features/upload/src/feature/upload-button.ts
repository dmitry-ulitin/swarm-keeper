import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { UploadHub } from '@swarm-keeper/web-core';
import { UploadQueue } from '../data-access';

/**
 * The header's "Upload" button: picks photos, videos and PDFs (as documents) straight into the
 * queue, or ZIPs of them; on a documents page, PDFs and images, as documents.
 */
@Component({
  selector: 'sk-upload-button',
  imports: [MatButtonModule, MatIconModule, TranslocoPipe],
  template: `
    <button matButton="tonal" type="button" data-test="upload-button" (click)="input.click()">
      <mat-icon svgIcon="upload" />{{ 'shell.upload' | transloco }}
    </button>
    <input
      #input
      hidden
      type="file"
      multiple
      [accept]="accept()"
      data-test="upload-input"
      (change)="pick(input)"
    />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UploadButton {
  private readonly queue = inject(UploadQueue);
  private readonly hub = inject(UploadHub);

  protected readonly accept = computed(() =>
    this.hub.pageKind() === 'document'
      ? 'application/pdf,image/*,.zip'
      : 'image/*,video/*,application/pdf,.zip',
  );

  protected pick(input: HTMLInputElement): void {
    void this.queue.add(Array.from(input.files ?? []), this.hub.pageKind());
    input.value = '';
  }
}
