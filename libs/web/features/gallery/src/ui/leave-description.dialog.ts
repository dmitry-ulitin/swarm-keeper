import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

/** Asks before a description being typed is lost: closes with `true` to leave. */
@Component({
  selector: 'sk-leave-description-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './leave-description.dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LeaveDescriptionDialog {}
