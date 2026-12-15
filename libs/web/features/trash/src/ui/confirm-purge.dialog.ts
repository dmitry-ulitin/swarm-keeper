import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

export interface ConfirmPurgeData {
  /** How many items go. */
  count: number;
  /** Empty trash rather than Delete forever on a selection. */
  all: boolean;
}

/** Asks before anything is deleted for good: closes with `true` on confirm. */
@Component({
  selector: 'sk-confirm-purge-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './confirm-purge.dialog.html',
  styles: `
    .danger {
      --mat-button-filled-container-color: var(--danger);
      --mat-button-filled-label-text-color: var(--on-danger);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'alertdialog' },
})
export class ConfirmPurgeDialog {
  protected readonly data = inject<ConfirmPurgeData>(MAT_DIALOG_DATA);
}
