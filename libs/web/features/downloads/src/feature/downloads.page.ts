import { ChangeDetectionStrategy, Component, computed, effect, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService } from '@swarm-keeper/web-core';
import { formatFileSize } from '@swarm-keeper/web-ui';
import { type Export, ExportQueue, ExportsApi, POLL_MS, exportsResource } from '../data-access';

/**
 * Keys built in code, listed for transloco-keys-manager:
 * t(downloads.page.items, downloads.page.itemsSize, downloads.page.format.original, downloads.page.format.jpeg, downloads.page.state.queued,
 *   downloads.page.state.building, downloads.page.state.ready, downloads.page.state.failed,
 *   downloads.page.state.cancelled)
 */

const working = (e: Export) => e.status === 'queued' || e.status === 'building';

/**
 * Settings → Downloads: the caller's ZIP downloads, newest first, each with what it holds, its
 * state and what can be done with it. Read again every 2 s while one is being prepared.
 */
@Component({
  selector: 'sk-downloads-page',
  imports: [MatButtonModule, MatIconModule, TranslocoPipe],
  templateUrl: './downloads.page.html',
  styleUrl: './downloads.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DownloadsPage {
  private readonly api = inject(ExportsApi);
  private readonly queue = inject(ExportQueue);
  protected readonly lang = inject(AppearanceService).lang;
  protected readonly list = exportsResource();
  protected readonly exports = computed(() =>
    this.list.hasValue() ? this.list.value().items : [],
  );
  private readonly dates = computed(
    () => new Intl.DateTimeFormat(this.lang(), { dateStyle: 'medium' }),
  );

  constructor() {
    effect((onCleanup) => {
      if (this.list.isLoading() || !this.exports().some(working)) return;
      const timer = setTimeout(() => this.list.reload(), POLL_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected fileUrl(id: string): string {
    return this.api.fileUrl(id);
  }

  /** The keys of the line saying how many items, in which format, and the size once ready. */
  protected meta(e: Export): { key: string; format: string; size: string } {
    const ready = e.status === 'ready' && e.size !== null;
    return {
      key: ready ? 'downloads.page.itemsSize' : 'downloads.page.items',
      format: `downloads.page.format.${e.format}`,
      size: ready ? formatFileSize(e.size ?? 0, this.lang()) : '',
    };
  }

  protected date(iso: string | null): string {
    return iso ? this.dates().format(new Date(iso)) : '';
  }

  protected async cancel(id: string): Promise<void> {
    await this.queue.cancel(id);
    this.list.reload();
  }

  protected async remove(id: string): Promise<void> {
    await this.api.remove(id);
    this.queue.dismiss(id);
    this.list.reload();
  }
}
