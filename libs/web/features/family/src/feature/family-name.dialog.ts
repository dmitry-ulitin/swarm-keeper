import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormField, form, maxLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe } from '@jsverse/transloco';

export interface FamilyNameDialogData {
  name: string;
}

const NAME_MAX = 100;

/** A new name for the family; closes with it trimmed, or with nothing on Cancel. */
@Component({
  selector: 'sk-family-name-dialog',
  imports: [
    FormField,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    TranslocoPipe,
  ],
  templateUrl: './family-name.dialog.html',
  styleUrl: './family.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyNameDialog {
  protected readonly data = inject<FamilyNameDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<FamilyNameDialog, string | undefined>>(MatDialogRef);

  protected readonly model = signal({ name: this.data.name });
  protected readonly nameForm = form(this.model, (path) => {
    required(path.name);
    maxLength(path.name, NAME_MAX);
  });
  private readonly trimmed = computed(() => this.model().name.trim());
  protected readonly canSave = computed(() => {
    const name = this.trimmed();
    return name.length > 0 && name.length <= NAME_MAX && name !== this.data.name;
  });

  protected save(event?: Event): void {
    event?.preventDefault();
    if (this.canSave()) this.ref.close(this.trimmed());
  }

  protected cancel(): void {
    this.ref.close(undefined);
  }
}
