import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AppearanceService, AuthService, filesFromDrop } from '@swarm-keeper/web-core';
import { UploadQueue } from '../data-access';
import { UploadItem } from '../ui';
import { shareLastRun } from './share-run';

/** `/upload`: drop or choose files and folders, and follow the queue. */
@Component({
  selector: 'sk-upload-page',
  imports: [MatButtonModule, MatIconModule, TranslocoPipe, UploadItem],
  templateUrl: './upload.page.html',
  styleUrl: './upload.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UploadPage {
  protected readonly queue = inject(UploadQueue);
  protected readonly lang = inject(AppearanceService).lang;

  /** Finished rows collapse into one; everything else shows as a row. */
  protected readonly rows = computed(() => this.queue.items().filter((i) => i.step !== 'done'));
  protected readonly summary = this.queue.summary;
  protected readonly hasSummary = computed(() => {
    const { total, skipped, archives, unopened } = this.summary();
    return total + skipped + archives.length + unopened.length > 0;
  });
  /** Nothing left to do: the summary becomes the batch's result. */
  protected readonly finished = computed(() => this.summary().active === 0);
  protected readonly hasFailures = computed(() => this.finished() && this.summary().failed > 0);
  /** Files that failed, or ZIPs that could not be opened. */
  protected readonly hasProblems = computed(
    () => this.hasFailures() || (this.finished() && this.summary().unopened.length > 0),
  );
  private readonly auth = inject(AuthService);
  /**
   * The finished run uploaded new files, which are private until shown to the family; alone there
   * is nobody to show them to.
   */
  protected readonly canShare = computed(() => {
    const run = this.queue.lastRun();
    return !this.auth.personal() && run !== null && run.assetIds.length > 0 && !run.shared;
  });
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);
  protected dragging = false;

  protected share(): void {
    void shareLastRun(this.queue, this.snackBar, this.transloco);
  }

  /** t(shell.makeDocumentFailed) */
  protected makeDocument(id: string): void {
    this.queue.makeDocument(id).catch(() =>
      this.snackBar.open(this.transloco.translate('shell.makeDocumentFailed'), undefined, {
        duration: 5000,
      }),
    );
  }

  protected pick(input: HTMLInputElement): void {
    void this.queue.add(Array.from(input.files ?? []));
    input.value = '';
  }

  protected over(event: DragEvent): void {
    event.preventDefault();
    this.dragging = true;
  }

  protected async drop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.dragging = false;
    if (event.dataTransfer) void this.queue.add(await filesFromDrop(event.dataTransfer));
  }
}
