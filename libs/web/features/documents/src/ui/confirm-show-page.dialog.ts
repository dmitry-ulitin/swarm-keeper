import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

/**
 * Asks before private pictures become pages of a document the family sees: closes with `true` on
 * confirm. Focus starts on Cancel, so a stray Enter shows nothing to the family.
 */
@Component({
  selector: 'sk-confirm-show-page-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './confirm-show-page.dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'alertdialog' },
})
export class ConfirmShowPageDialog {}
