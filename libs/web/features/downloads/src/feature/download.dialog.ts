import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatRadioModule } from '@angular/material/radio';
import { TranslocoPipe, provideTranslocoScope } from '@jsverse/transloco';
import type { Export, ExportEstimate } from '../data-access';
import { AppearanceService, type DownloadTarget } from '@swarm-keeper/web-core';
import { formatFileSize } from '@swarm-keeper/web-ui';
import { ExportsApi } from '../data-access';

export interface DownloadDialogData {
  target: DownloadTarget;
}

/** Error codes the dialog explains; anything else is `unknown`. */
const KNOWN = new Set(['EXPORT_TOO_LARGE', 'EXPORT_BUSY', 'EXPORT_EMPTY']);

/**
 * t(downloads.errors.EXPORT_TOO_LARGE, downloads.errors.EXPORT_BUSY, downloads.errors.EXPORT_EMPTY,
 *   downloads.errors.unknown)
 */

/**
 * Asks Originals or JPEG for a download, with what it will pack (asked from the server), and
 * starts it: closes with the created export, or stays open and says why it could not.
 */
@Component({
  selector: 'sk-download-dialog',
  imports: [MatButtonModule, MatDialogModule, MatRadioModule, TranslocoPipe],
  providers: [provideTranslocoScope('downloads')],
  templateUrl: './download.dialog.html',
  styleUrl: './download.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-test': 'download-dialog' },
})
export class DownloadDialog {
  private readonly data = inject<DownloadDialogData>(MAT_DIALOG_DATA);
  private readonly api = inject(ExportsApi);
  private readonly ref = inject<MatDialogRef<DownloadDialog, Export>>(MatDialogRef);
  private readonly lang = inject(AppearanceService).lang;

  protected readonly estimate = signal<ExportEstimate | null>(null);
  protected readonly format = signal<Export['format']>('original');
  protected readonly starting = signal(false);
  private readonly failure = signal<{ code: string; params: Record<string, unknown> } | null>(null);

  protected readonly size = computed(() => {
    const e = this.estimate();
    return e ? formatFileSize(e.bytes, this.lang()) : '';
  });
  protected readonly error = computed(() => {
    const f = this.failure();
    if (!f) return null;
    const known = KNOWN.has(f.code);
    const number = new Intl.NumberFormat(this.lang());
    return {
      key: `downloads.errors.${known ? f.code : 'unknown'}`,
      params: {
        maxItems: number.format(Number(f.params['maxItems'] ?? 0)),
        maxSize: formatFileSize(Number(f.params['maxBytes'] ?? 0), this.lang()),
      },
    };
  });
  protected readonly canStart = computed(
    () => this.estimate() !== null && this.failure() === null && !this.starting(),
  );

  constructor() {
    this.api.estimate(this.data.target).then(
      (e) => this.estimate.set(e),
      (error: unknown) => this.failure.set(codeOf(error)),
    );
  }

  protected async start(): Promise<void> {
    if (!this.canStart()) return;
    this.starting.set(true);
    try {
      this.ref.close(await this.api.create(this.data.target, this.format()));
    } catch (error) {
      this.failure.set(codeOf(error));
    } finally {
      this.starting.set(false);
    }
  }
}

function codeOf(error: unknown): { code: string; params: Record<string, unknown> } {
  const body = error instanceof HttpErrorResponse ? error.error : null;
  return typeof body?.code === 'string'
    ? { code: body.code, params: body.params ?? {} }
    : { code: 'unknown', params: {} };
}
