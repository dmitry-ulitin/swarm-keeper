import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

export interface ConfirmAlbumDeleteData {
  /** The album's title, shown as typed. */
  title: string;
}

/** Asks before an album is deleted: closes with `true` on confirm. The photos stay. */
@Component({
  selector: 'sk-confirm-album-delete-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './confirm-album-delete.dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'alertdialog' },
})
export class ConfirmAlbumDeleteDialog {
  protected readonly data = inject<ConfirmAlbumDeleteData>(MAT_DIALOG_DATA);
}
