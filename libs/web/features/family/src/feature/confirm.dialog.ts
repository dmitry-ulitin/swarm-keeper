import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';

export interface ConfirmDialogData {
  titleKey: string;
  textKey: string;
  confirmKey: string;
  cancelKey: string;
  /** Values for the title's and text's placeholders. */
  params?: Record<string, string>;
  /** A destructive action: the confirm button is red. */
  danger?: boolean;
}

/** Yes or no: closes with `true` on confirm. */
@Component({
  selector: 'sk-family-confirm-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  template: `
    <h2 mat-dialog-title>{{ data.titleKey | transloco: data.params }}</h2>
    <mat-dialog-content>
      <p class="hint">{{ data.textKey | transloco: data.params }}</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button matButton="text" type="button" [mat-dialog-close]="false">
        {{ data.cancelKey | transloco }}
      </button>
      <button
        matButton="filled"
        type="button"
        data-test="confirm"
        [class.danger-fill]="data.danger"
        [mat-dialog-close]="true"
      >
        {{ data.confirmKey | transloco }}
      </button>
    </mat-dialog-actions>
  `,
  styleUrl: './family.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfirmDialog {
  protected readonly data = inject<ConfirmDialogData>(MAT_DIALOG_DATA);
}
