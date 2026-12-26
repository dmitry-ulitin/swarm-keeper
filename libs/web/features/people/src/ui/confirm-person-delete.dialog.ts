import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

export interface ConfirmPersonDeleteData {
  name: string;
  /** Documents the caller sees that name the person. */
  documents: number;
  /** Photos the caller sees that they are named on. */
  photos: number;
}

/** Asks before a person is deleted: closes with `true` on confirm. */
@Component({
  selector: 'sk-confirm-person-delete-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './confirm-person-delete.dialog.html',
  styles: `
    /* A long name with no spaces wraps. */
    h2 {
      overflow-wrap: anywhere;
    }
    .danger {
      --mat-button-filled-container-color: var(--danger);
      --mat-button-filled-label-text-color: var(--on-danger);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'alertdialog' },
})
export class ConfirmPersonDeleteDialog {
  protected readonly data = inject<ConfirmPersonDeleteData>(MAT_DIALOG_DATA);
}
