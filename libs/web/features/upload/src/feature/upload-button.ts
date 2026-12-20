import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { UploadQueue } from '../data-access';

/** The header's "Upload" button: picks photos and videos straight into the queue. */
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
      accept="image/*,video/*,application/pdf"
      data-test="upload-input"
      (change)="pick(input)"
    />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UploadButton {
  private readonly queue = inject(UploadQueue);

  protected pick(input: HTMLInputElement): void {
    this.queue.add(Array.from(input.files ?? []));
    input.value = '';
  }
}
