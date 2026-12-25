import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  linkedSignal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService, AuthService, CanDirective } from '@swarm-keeper/web-core';
import { formatFileSize } from '@swarm-keeper/web-ui';
import {
  type ArchiveKind,
  type Export,
  ExportQueue,
  ExportsApi,
  POLL_MS,
  exportsResource,
} from '../data-access';
import { ExportParts } from '../ui';
import { ArchiveDialog, type ArchiveDialogData } from './archive.dialog';

/**
 * Keys built in code, listed for transloco-keys-manager:
 * t(downloads.page.items, downloads.page.itemsSize, downloads.page.format.original, downloads.page.format.jpeg, downloads.page.state.queued,
 *   downloads.page.state.building, downloads.page.state.ready, downloads.page.state.failed,
 *   downloads.page.state.cancelled, downloads.page.kind.mine, downloads.page.kind.family,
 *   downloads.page.kind.all)
 */

const isArchive = (e: Export) => e.kind === 'mine' || e.kind === 'family';
const working = (e: Export) => e.status === 'queued' || e.status === 'building';

/**
 * Settings → Downloads: archives of everything one has, and the caller's ZIP downloads, newest first, each with what it holds, its
 * state and what can be done with it. Read again every 2 s while one is being prepared.
 */
@Component({
  selector: 'sk-downloads-page',
  imports: [CanDirective, ExportParts, MatButtonModule, MatIconModule, TranslocoPipe],
  templateUrl: './downloads.page.html',
  styleUrl: './downloads.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DownloadsPage {
  private readonly api = inject(ExportsApi);
  private readonly queue = inject(ExportQueue);
  private readonly dialog = inject(MatDialog);
  private readonly auth = inject(AuthService);
  protected readonly lang = inject(AppearanceService).lang;
  /** Nobody else is in the family: there is one archive, and it is all theirs. */
  protected readonly personal = this.auth.personal;
  protected readonly list = exportsResource();
  /** The last list that loaded, kept through a failed poll; null until one has. */
  protected readonly loaded = linkedSignal<Export[] | null, Export[] | null>({
    source: () => (this.list.hasValue() ? this.list.value().items : null),
    computation: (items, previous) => items ?? previous?.value ?? null,
  });
  protected readonly exports = computed(() => this.loaded() ?? []);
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

  /** The key of an archive's name; null for a ZIP, which is called by its file name. */
  protected archiveName(e: Export): string | null {
    return isArchive(e) ? `downloads.page.kind.${this.personal() ? 'all' : e.kind}` : null;
  }

  /** Links to an archive's parts, by number. */
  protected readonly partUrls = computed(
    () =>
      new Map(this.exports().map((e) => [e.id, (n: number) => this.api.partUrl(e.id, n)] as const)),
  );

  /**
   * Alone, everything there is. The server lets only who has a second factor export a family's
   * archive; without it one still gets everything of one's own.
   */
  protected prepareAll(): void {
    const whole =
      this.auth.permissions().includes('archive:export') && !this.auth.twoFactorRequired();
    this.prepare(whole ? 'family' : 'mine');
  }

  protected prepare(kind: ArchiveKind): void {
    this.dialog
      .open<ArchiveDialog, ArchiveDialogData, Export>(ArchiveDialog, {
        data: { kind, personal: this.personal() },
      })
      .afterClosed()
      .subscribe((created) => {
        if (created) this.list.reload();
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

  protected number(value: number): string {
    return new Intl.NumberFormat(this.lang()).format(value);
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
