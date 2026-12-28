import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

export interface ConfirmTagMergeData {
  /** The tag being renamed. */
  from: string;
  /** The existing tag it becomes, as listed. */
  into: string;
  /** What carries `from`, in words: "3 photos and videos, 1 document". */
  on: string;
}

/** Asks before a rename merges one tag into another: closes with `true` on confirm. */
@Component({
  selector: 'sk-confirm-tag-merge-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './confirm-tag-merge.dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'alertdialog' },
})
export class ConfirmTagMergeDialog {
  protected readonly data = inject<ConfirmTagMergeData>(MAT_DIALOG_DATA);
}
