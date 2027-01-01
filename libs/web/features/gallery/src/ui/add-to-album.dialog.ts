import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormField, form, maxLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { TranslocoPipe } from '@jsverse/transloco';
import { pictureUrl } from '@swarm-keeper/web-ui';
import { ALBUM_TITLE_MAX } from './album-form.dialog';

type Visibility = 'private' | 'family';

/** What the dialog lists of an album (the API's `Album` fits). */
export interface AddToAlbumOption {
  id: string;
  title: string;
  visibility: Visibility;
  coverAssetId: string | null;
  coverPictureVersion: number;
  count: number;
  /** Friends see it by a link. */
  linkOpen: boolean;
}

export interface AddToAlbumData {
  /** The albums the caller may add to. */
  albums: AddToAlbumOption[];
  /** Nobody else is in the family: no locks, and a new album is private without a question. */
  personal?: boolean;
}

/** An album picked from the list, or a new one to create first; `undefined` cancels. */
export type AddToAlbumResult =
  { albumId: string } | { create: { title: string; visibility: Visibility } } | undefined;

/** Picks the album photos go to, or names a new one (title and who sees it) in place. */
@Component({
  selector: 'sk-add-to-album-dialog',
  imports: [
    FormField,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatRadioModule,
    TranslocoPipe,
  ],
  templateUrl: './add-to-album.dialog.html',
  styleUrl: './add-to-album.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddToAlbumDialog {
  protected readonly data = inject<AddToAlbumData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<AddToAlbumDialog, AddToAlbumResult>>(MatDialogRef);

  /** The new-album form is shown instead of the list. */
  protected readonly creating = signal(false);
  protected readonly model = signal({ title: '' });
  protected readonly titleForm = form(this.model, (path) => {
    required(path.title);
    maxLength(path.title, ALBUM_TITLE_MAX);
  });
  protected readonly max = ALBUM_TITLE_MAX;
  protected readonly visibility = signal<Visibility>(this.data.personal ? 'private' : 'family');
  private readonly trimmed = computed(() => this.model().title.trim());
  protected readonly tooLong = computed(() => this.trimmed().length > ALBUM_TITLE_MAX);
  protected readonly canCreate = computed(
    () => this.trimmed().length > 0 && this.trimmed().length <= ALBUM_TITLE_MAX,
  );

  protected thumb(album: AddToAlbumOption): string | null {
    const { coverAssetId, coverPictureVersion } = album;
    return coverAssetId && pictureUrl(coverAssetId, 'thumb', coverPictureVersion, 256);
  }

  protected pick(albumId: string): void {
    this.ref.close({ albumId });
  }

  protected create(event?: Event): void {
    event?.preventDefault();
    if (!this.creating()) return;
    if (this.canCreate()) {
      this.ref.close({ create: { title: this.trimmed(), visibility: this.visibility() } });
    }
  }

  protected cancel(): void {
    this.ref.close(undefined);
  }
}
