import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormField, form, maxLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { TranslocoPipe } from '@jsverse/transloco';

type Visibility = 'private' | 'family';

export interface AlbumFormData {
  mode: 'create' | 'rename';
  title?: string;
  visibility?: Visibility;
  /** Nobody else is in the family: a new album is its author's, and who sees it is not asked. */
  personal?: boolean;
}

export interface AlbumFormResult {
  title: string;
  visibility: Visibility;
}

/** Album titles are typed by people: trimmed, 1 to 200 characters (the API's limit). */
export const ALBUM_TITLE_MAX = 200;

/**
 * A new album's title and who sees it, or a new title for an album. Closes with the trimmed
 * title, or with nothing on Cancel.
 */
@Component({
  selector: 'sk-album-form-dialog',
  imports: [
    FormField,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatRadioModule,
    TranslocoPipe,
  ],
  templateUrl: './album-form.dialog.html',
  styleUrl: './album-form.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AlbumFormDialog {
  protected readonly data = inject<AlbumFormData>(MAT_DIALOG_DATA);
  private readonly ref =
    inject<MatDialogRef<AlbumFormDialog, AlbumFormResult | undefined>>(MatDialogRef);

  protected readonly model = signal({ title: this.data.title ?? '' });
  protected readonly titleForm = form(this.model, (path) => {
    required(path.title);
    maxLength(path.title, ALBUM_TITLE_MAX);
  });
  protected readonly max = ALBUM_TITLE_MAX;
  protected readonly visibility = signal<Visibility>(
    this.data.visibility ?? (this.data.personal ? 'private' : 'family'),
  );
  private readonly trimmed = computed(() => this.model().title.trim());
  protected readonly tooLong = computed(() => this.trimmed().length > ALBUM_TITLE_MAX);
  protected readonly canSave = computed(() => {
    const title = this.trimmed();
    if (title.length === 0 || title.length > ALBUM_TITLE_MAX) return false;
    return this.data.mode === 'create' || title !== this.data.title;
  });

  protected save(event?: Event): void {
    event?.preventDefault();
    if (this.canSave()) this.ref.close({ title: this.trimmed(), visibility: this.visibility() });
  }

  protected cancel(): void {
    this.ref.close(undefined);
  }
}
