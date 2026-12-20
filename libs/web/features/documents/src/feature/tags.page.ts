import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { CanDirective, UploadHub } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import { DocumentsApi, errorKey, tagsResource } from '../data-access';
import { ConfirmTagMergeDialog, type ConfirmTagMergeData, MAX_TAG } from '../ui';

const SAY_MS = 6000;

interface Tag {
  name: string;
  count: number;
}

/**
 * `/tags`: the tags on documents the caller sees, with their counts. Members rename them in
 * place; a name another tag has (any case) merges the two, after asking.
 */
@Component({
  selector: 'sk-tags-page',
  imports: [
    CanDirective,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    RouterLink,
    TranslocoPipe,
  ],
  templateUrl: './tags.page.html',
  styleUrl: './people.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TagsPage {
  private readonly api = inject(DocumentsApi);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);

  protected readonly tags = tagsResource();
  /** The tag being renamed, and the name typed so far. */
  protected readonly renaming = signal<{ from: string; name: string } | null>(null);
  protected readonly busy = signal(false);
  protected readonly maxName = MAX_TAG;

  constructor() {
    // The header's Upload makes documents while this page is shown.
    inject(UploadHub).uploadDocumentsHere(inject(DestroyRef));
  }

  protected rename(tag: Tag): void {
    this.renaming.set({ from: tag.name, name: tag.name });
  }

  protected typed(name: string): void {
    this.renaming.update((value) => (value ? { ...value, name } : value));
  }

  protected canSave(tag: Tag): boolean {
    const name = this.renaming()?.name.trim() ?? '';
    return name.length > 0 && name.length <= MAX_TAG && name !== tag.name && !this.busy();
  }

  protected async save(tag: Tag, event?: Event): Promise<void> {
    event?.preventDefault();
    const name = this.renaming()?.name.trim();
    if (!name || !this.canSave(tag)) return;
    const lower = name.toLowerCase();
    const into = this.list().find(
      (other) => other.name !== tag.name && other.name.toLowerCase() === lower,
    );
    if (into) {
      const data: ConfirmTagMergeData = { from: tag.name, into: into.name, count: tag.count };
      const ref = this.dialog.open(ConfirmTagMergeDialog, { data });
      if ((await firstValueFrom(ref.afterClosed())) !== true) return;
    }
    await this.run(async () => {
      await this.api.renameTag(tag.name, into ? into.name : name);
      this.renaming.set(null);
    });
  }

  protected list(): Tag[] {
    return this.tags.hasValue() ? this.tags.value().tags : [];
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await action();
    } catch (error) {
      this.snackBar.open(this.transloco.translate(errorKey(error)), undefined, {
        duration: SAY_MS,
      });
    } finally {
      this.busy.set(false);
      this.tags.reload();
    }
  }
}
