import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

export interface ConfirmTrashData {
  /** How many selected items go to the trash. */
  count: number;
}

/**
 * Asks before a selection of several items goes to the trash: closes with `true` on confirm.
 * Not a danger action, since the trash and Undo bring them back.
 */
@Component({
  selector: 'sk-confirm-trash-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './confirm-trash.dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'alertdialog' },
})
export class ConfirmTrashDialog {
  protected readonly data = inject<ConfirmTrashData>(MAT_DIALOG_DATA);
}
