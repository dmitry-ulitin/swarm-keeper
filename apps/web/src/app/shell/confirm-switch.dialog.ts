import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

export interface ConfirmSwitchData {
  /** The family being switched to. */
  family: string;
  /** Files that would not be uploaded. */
  count: number;
}

/** Asks before a family switch stops the uploads under way: closes with `true` on confirm. */
@Component({
  selector: 'sk-confirm-switch-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './confirm-switch.dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'alertdialog' },
})
export class ConfirmSwitchDialog {
  protected readonly data = inject<ConfirmSwitchData>(MAT_DIALOG_DATA);
}
