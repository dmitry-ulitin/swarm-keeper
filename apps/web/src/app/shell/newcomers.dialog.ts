import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService } from '@swarm-keeper/web-core';

export interface NewcomersDialogData {
  /** Those who joined since the person was alone. */
  names: readonly string[];
}

/**
 * Somebody joined what was one person's archive: what they do not see, and how to show it to them.
 * Closes with `true` from OK.
 */
@Component({
  selector: 'sk-newcomers-dialog',
  imports: [MatButtonModule, MatDialogModule, MatIconModule, TranslocoPipe],
  templateUrl: './newcomers.dialog.html',
  styleUrl: './newcomers.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-test': 'newcomers' },
})
export class NewcomersDialog {
  private readonly data = inject<NewcomersDialogData>(MAT_DIALOG_DATA);
  private readonly lang = inject(AppearanceService).lang;

  protected readonly count = this.data.names.length;
  protected readonly names = computed(() =>
    new Intl.ListFormat(this.lang()).format(this.data.names),
  );
}
