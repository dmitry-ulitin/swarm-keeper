import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

/** So many albums are named; of the others it is said how many there are. */
const NAMED = 3;

export interface LeaveAlbumsData {
  /** How many photos leave albums. */
  count: number;
  /** The titles of the family albums they leave, at least one. */
  titles: readonly string[];
}

/** Asks before photos made private leave the family albums: closes with `true` to go on. */
@Component({
  selector: 'sk-leave-albums-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './leave-albums.dialog.html',
  styleUrl: './leave-albums.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'alertdialog' },
})
export class LeaveAlbumsDialog {
  protected readonly data = inject<LeaveAlbumsData>(MAT_DIALOG_DATA);
  protected readonly titles = this.data.titles
    .slice(0, NAMED)
    .map((title) => `«${title}»`)
    .join(', ');
  protected readonly more = Math.max(this.data.titles.length - NAMED, 0);
}
