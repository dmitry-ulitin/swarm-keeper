import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

/** Asks before unsaved changes are lost: closes with `true` to leave. */
@Component({
  selector: 'sk-leave-form-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './leave-form.dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LeaveFormDialog {}
