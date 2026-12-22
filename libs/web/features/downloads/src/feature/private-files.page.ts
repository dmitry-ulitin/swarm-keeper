import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { ActivatedRoute } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService } from '@swarm-keeper/web-core';
import { FileSizePipe } from '@swarm-keeper/web-ui';
import { DepartedApi, type DepartedFiles, POLL_MS, departedResource } from '../data-access';
import { ExportParts } from '../ui';

/**
 * Someone who left a family, or was removed from it, downloads the private files they had there,
 * until the day those are erased. The state texts are those of Settings → Downloads.
 */
@Component({
  selector: 'sk-private-files-page',
  imports: [ExportParts, FileSizePipe, MatButtonModule, TranslocoPipe],
  templateUrl: './private-files.page.html',
  styleUrl: './private-files.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PrivateFilesPage {
  private readonly api = inject(DepartedApi);
  private readonly familyId = inject(ActivatedRoute).snapshot.paramMap.get('familyId') ?? '';
  protected readonly lang = inject(AppearanceService).lang;
  protected readonly files = departedResource(this.familyId);
  protected readonly busy = signal(false);
  protected readonly startFailed = signal(false);

  protected readonly gone = computed(() => {
    const error = this.files.error();
    return error instanceof HttpErrorResponse && error.status === 404;
  });
  /** What loaded last, kept through a failed poll; null until then, and once nothing is left. */
  protected readonly loaded = linkedSignal<
    { files: DepartedFiles | null; gone: boolean },
    DepartedFiles | null
  >({
    source: () => ({
      files: this.files.hasValue() ? this.files.value() : null,
      gone: this.gone(),
    }),
    computation: ({ files, gone }, previous) => (gone ? null : (files ?? previous?.value ?? null)),
  });
  protected readonly current = computed(() => this.loaded()?.export ?? null);
  protected readonly working = computed(() => {
    const status = this.current()?.status;
    return status === 'queued' || status === 'building';
  });
  protected readonly canPrepare = computed(
    () => !this.working() && this.current()?.status !== 'ready',
  );
  protected readonly partUrl = (n: number) => this.api.partUrl(this.familyId, n);

  constructor() {
    effect((onCleanup) => {
      if (this.files.isLoading() || !this.working()) return;
      const timer = setTimeout(() => this.files.reload(), POLL_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  // Both dates are UTC days, the ones the emails name: an archive may expire with the files.

  protected eraseDay(iso: string): string {
    return new Intl.DateTimeFormat(this.lang(), { dateStyle: 'long', timeZone: 'UTC' }).format(
      new Date(iso),
    );
  }

  protected date(iso: string | null): string {
    return iso
      ? new Intl.DateTimeFormat(this.lang(), { dateStyle: 'medium', timeZone: 'UTC' }).format(
          new Date(iso),
        )
      : '';
  }

  protected number(value: number): string {
    return new Intl.NumberFormat(this.lang()).format(value);
  }

  protected prepare(): Promise<void> {
    return this.change(() => this.api.create(this.familyId), true);
  }

  protected cancel(): Promise<void> {
    return this.change(() => this.api.cancel(this.familyId), false);
  }

  /** Does it, then reads the page again: also after a failure, when another tab was faster. */
  private async change(act: () => Promise<unknown>, starting: boolean): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.startFailed.set(false);
    try {
      await act();
    } catch (error) {
      const busy = error instanceof HttpErrorResponse && error.error?.code === 'EXPORT_BUSY';
      this.startFailed.set(starting && !busy);
    } finally {
      this.busy.set(false);
      this.files.reload();
    }
  }
}
