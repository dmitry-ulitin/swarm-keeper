import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

export interface SharePrivateData {
  /** How many of the caller's own photos are private. */
  count: number;
  /** `add`: adding photos to a family album; `album`: making a private album the family's. */
  mode: 'add' | 'album';
}

/** `share` shows them to the family, `keep` leaves them private; `undefined` cancels. */
export type SharePrivateResult = 'share' | 'keep' | undefined;

/**
 * Asks whether the caller's private photos going into a family album should be shown to the
 * family. Nothing becomes visible without this answer.
 */
@Component({
  selector: 'sk-share-private-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './share-private.dialog.html',
  styleUrl: './share-private.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SharePrivateDialog {
  protected readonly data = inject<SharePrivateData>(MAT_DIALOG_DATA);
}
