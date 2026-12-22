import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { TranslocoPipe, provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService } from '@swarm-keeper/web-core';
import { formatFileSize } from '@swarm-keeper/web-ui';
import { type ArchiveEstimate, type ArchiveKind, type Export, ExportsApi } from '../data-access';

export interface ArchiveDialogData {
  kind: ArchiveKind;
}

/** Error codes the dialog explains; anything else is `unknown`. */
const KNOWN = new Set(['EXPORT_BUSY', 'EXPORT_EMPTY']);

/**
 * Keys built in code, listed for transloco-keys-manager:
 * t(downloads.archive.mineTitle, downloads.archive.familyTitle, downloads.archive.mineText,
 *   downloads.archive.familyText, downloads.archive.errors.EXPORT_BUSY,
 *   downloads.archive.errors.EXPORT_EMPTY, downloads.archive.errors.unknown)
 */

/**
 * Before an archive export: what it holds, how much that is and in how many parts (asked from the
 * server). Closes with the created export, or stays open and says why it could not start.
 */
@Component({
  selector: 'sk-archive-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslocoPipe],
  providers: [provideTranslocoScope('downloads')],
  templateUrl: './archive.dialog.html',
  styleUrl: './archive.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-test': 'archive-dialog' },
})
export class ArchiveDialog {
  protected readonly kind = inject<ArchiveDialogData>(MAT_DIALOG_DATA).kind;
  private readonly api = inject(ExportsApi);
  private readonly ref = inject<MatDialogRef<ArchiveDialog, Export>>(MatDialogRef);
  private readonly lang = inject(AppearanceService).lang;

  protected readonly estimate = signal<ArchiveEstimate | null>(null);
  protected readonly starting = signal(false);
  /** The key of the error's text. */
  protected readonly error = signal<string | null>(null);
  protected readonly size = computed(() =>
    formatFileSize(this.estimate()?.bytes ?? 0, this.lang()),
  );
  protected readonly canStart = computed(
    () => this.estimate() !== null && this.error() === null && !this.starting(),
  );

  constructor() {
    this.api.estimateArchive(this.kind).then(
      (e) => this.estimate.set(e),
      (error: unknown) => this.error.set(keyOf(error)),
    );
  }

  protected async start(): Promise<void> {
    if (!this.canStart()) return;
    this.starting.set(true);
    try {
      this.ref.close(await this.api.createArchive(this.kind));
    } catch (error) {
      this.error.set(keyOf(error));
    } finally {
      this.starting.set(false);
    }
  }
}

function keyOf(error: unknown): string {
  const code = error instanceof HttpErrorResponse ? error.error?.code : null;
  return `downloads.archive.errors.${KNOWN.has(code) ? code : 'unknown'}`;
}
