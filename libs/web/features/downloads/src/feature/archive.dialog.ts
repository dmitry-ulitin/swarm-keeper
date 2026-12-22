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
 *   downloads.archive.errors.EXPORT_EMPTY, downloads.archive.errors.unknown,
 *   downloads.archive.start, downloads.archive.retry)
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
  private readonly failure = signal<string | null>(null);
  /** The key of the error's text. */
  protected readonly error = computed(() => {
    const code = this.failure();
    return code && `downloads.archive.errors.${code}`;
  });
  /** Whatever is not one of the server's refusals (the network, say) may pass: offer it again. */
  protected readonly retry = computed(() => this.failure() === 'unknown');
  protected readonly size = computed(() =>
    formatFileSize(this.estimate()?.bytes ?? 0, this.lang()),
  );
  protected readonly canStart = computed(
    () =>
      !this.starting() && (this.retry() || (this.estimate() !== null && this.failure() === null)),
  );

  constructor() {
    void this.count();
  }

  private async count(): Promise<void> {
    try {
      this.estimate.set(await this.api.estimateArchive(this.kind));
    } catch (error) {
      this.failure.set(codeOf(error));
    }
  }

  protected async start(): Promise<void> {
    if (!this.canStart()) return;
    this.failure.set(null);
    // Without the estimate that is what failed: nothing starts before the person has seen it.
    if (!this.estimate()) return this.count();
    this.starting.set(true);
    try {
      this.ref.close(await this.api.createArchive(this.kind));
    } catch (error) {
      this.failure.set(codeOf(error));
    } finally {
      this.starting.set(false);
    }
  }
}

function codeOf(error: unknown): string {
  const code = error instanceof HttpErrorResponse ? error.error?.code : null;
  return KNOWN.has(code) ? code : 'unknown';
}
