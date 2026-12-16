import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService } from '@swarm-keeper/web-core';

export interface LeaveDialogData {
  family: string;
  /** The caller's own live private files, which go with them. */
  privateFiles: number;
  filesDeleteAt: string;
}

/** Are you sure: what leaving means for access, shared files and private files. */
@Component({
  selector: 'sk-leave-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  templateUrl: './leave.dialog.html',
  styleUrl: './settings.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LeaveDialog {
  protected readonly data = inject<LeaveDialogData>(MAT_DIALOG_DATA);
  private readonly appearance = inject(AppearanceService);
  protected readonly date = computed(() =>
    new Intl.DateTimeFormat(this.appearance.lang(), { dateStyle: 'long' }).format(
      new Date(this.data.filesDeleteAt),
    ),
  );
}
