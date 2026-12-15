import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService, filesFromDrop } from '@swarm-keeper/web-core';
import { UploadQueue } from '../data-access';
import { UploadItem } from '../ui';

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
  /** Nothing left to do: the summary becomes the batch's result. */
  protected readonly finished = computed(() => this.summary().active === 0);
  protected readonly hasFailures = computed(() => this.finished() && this.summary().failed > 0);
  protected dragging = false;

  protected pick(input: HTMLInputElement): void {
    this.queue.add(Array.from(input.files ?? []));
    input.value = '';
  }

  protected over(event: DragEvent): void {
    event.preventDefault();
    this.dragging = true;
  }

  protected async drop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.dragging = false;
    if (event.dataTransfer) this.queue.add(await filesFromDrop(event.dataTransfer));
  }
}
