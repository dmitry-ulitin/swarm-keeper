import { ChangeDetectionStrategy, Component, type Signal, computed, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TranslocoPipe, provideTranslocoScope } from '@jsverse/transloco';

export interface PrepareZipData {
  /** `failed`, else the ZIP is on its way: `building` with its progress, or not begun. */
  state: Signal<string>;
  progress: Signal<{ done: number; total: number }>;
  /** The interface language, for the numbers. */
  lang: Signal<string>;
  retry: () => void;
}

/** t(shared-album.zip.title, shared-album.zip.failed) */

/** Shown while the ZIP of the whole album is being made. Closing it only stops the waiting. */
@Component({
  selector: 'sk-prepare-zip-dialog',
  imports: [MatButtonModule, MatDialogModule, MatProgressBarModule, TranslocoPipe],
  providers: [provideTranslocoScope({ scope: 'shared-album', alias: 'shared-album' })],
  templateUrl: './prepare-zip.dialog.html',
  styleUrl: './prepare-zip.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-test': 'prepare-zip-dialog' },
})
export class PrepareZipDialog {
  protected readonly data = inject<PrepareZipData>(MAT_DIALOG_DATA);

  protected readonly failed = computed(() => this.data.state() === 'failed');
  protected readonly building = computed(() => this.data.state() === 'building');
  protected readonly title = computed(() =>
    this.failed() ? 'shared-album.zip.failed' : 'shared-album.zip.title',
  );
  /** What a screen reader is told: it changes with the state, never with the progress. */
  protected readonly said = computed(() =>
    this.building() || this.failed() ? this.title() : 'shared-album.zip.queued',
  );
  protected readonly percent = computed(() => {
    const { done, total } = this.data.progress();
    return total ? Math.round((100 * done) / total) : 0;
  });
  protected readonly numbers = computed(() => {
    const format = new Intl.NumberFormat(this.data.lang());
    const { done, total } = this.data.progress();
    return { done: format.format(done), total: format.format(total) };
  });
}
