import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AuthService } from '@swarm-keeper/web-core';
import { ActionSnackBar } from '@swarm-keeper/web-ui';
import { filter } from 'rxjs';
import { type SkipPlace, UploadQueue, type UploadRunResult } from '../data-access';
import { shareLastRun } from './share-run';

/** How long the check mark stays after a run that went well. */
export const FINISHED_MS = 4000;
/** How long the "uploaded" message stays; one with failures stays until closed. */
const MESSAGE_MS = 6000;

/**
 * Keys built in code, listed for transloco-keys-manager:
 * t(shell.uploadDone, shell.uploadNothingNew, shell.uploadDuplicates, shell.uploadFailed, shell.uploadArePhotos,
 *   shell.uploadShow, shell.uploadDetails, shell.uploadShare, shell.uploadSkipped, shell.uploadSkippedDocuments,
 *   shell.uploadUnopened, shell.uploadArchives)
 */

/**
 * The header's upload status. While the queue works: a progress ring with the active count.
 * When a run ends: a message with its result, then a check mark for a while, or an error mark
 * that stays until the upload page is opened.
 */
@Component({
  selector: 'sk-upload-indicator',
  imports: [MatIconModule, RouterLink, TranslocoPipe],
  template: `
    @if (active() > 0) {
      <a
        class="ring"
        routerLink="/upload"
        data-test="upload-indicator"
        [style.--sk-progress.%]="percent()"
        [attr.aria-label]="'shell.uploading' | transloco: { count: active(), percent: percent() }"
        ><span class="count">{{ active() }}</span></a
      >
    } @else if (attention() === 'failed') {
      <a
        class="mark failed"
        routerLink="/upload"
        data-test="upload-failed"
        [attr.aria-label]="'shell.uploadHasFailures' | transloco"
        ><mat-icon svgIcon="error" aria-hidden="true"
      /></a>
    } @else if (attention() === 'convert') {
      <a
        class="mark convert"
        routerLink="/upload"
        data-test="upload-convert"
        [attr.aria-label]="'shell.uploadHasPhotos' | transloco"
        ><mat-icon svgIcon="description" aria-hidden="true"
      /></a>
    } @else if (attention() === 'done') {
      <span
        class="mark done"
        role="img"
        data-test="upload-finished"
        [attr.aria-label]="'shell.uploadFinished' | transloco"
        ><mat-icon svgIcon="check_circle" aria-hidden="true"
      /></span>
    }
  `,
  styles: `
    :host {
      display: inline-flex;
    }
    .ring,
    .mark {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      inline-size: var(--fa-control-h);
      block-size: var(--fa-control-h);
      border-radius: var(--radius-full);
      text-decoration: none;
    }
    .ring {
      background: conic-gradient(
        var(--brand) var(--sk-progress, 0%),
        var(--surface-300) var(--sk-progress, 0%)
      );
    }
    .count {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      inline-size: calc(100% - var(--space-2));
      block-size: calc(100% - var(--space-2));
      border-radius: var(--radius-full);
      background: var(--surface-000);
      color: var(--ink);
      font-size: var(--fa-fs-caption);
      font-weight: var(--type-body-strong-weight);
    }
    .mark mat-icon {
      inline-size: var(--fa-icon);
      block-size: var(--fa-icon);
    }
    .done {
      background: var(--success-container);
      color: var(--success);
    }
    .failed {
      background: var(--danger-container);
      color: var(--danger);
    }
    .convert {
      background: var(--brand-container);
      color: var(--on-brand-container);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UploadIndicator {
  private readonly queue = inject(UploadQueue);
  private readonly auth = inject(AuthService);
  private readonly snackBar = inject(MatSnackBar);
  private readonly actions = inject(ActionSnackBar);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);

  protected readonly active = computed(() => this.queue.summary().active);
  protected readonly percent = computed(() => Math.round((this.queue.progress() ?? 0) * 100));
  /** What the header shows once the queue is idle. */
  protected readonly attention = signal<'done' | 'failed' | 'convert' | null>(null);
  private clearTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // Announce runs that end while the header is on screen, not one that ended before; and each
    // once: a ZIP nothing came of makes the last run the latest again.
    let seen: number | undefined;
    let first = true;
    effect(() => {
      const run = this.queue.lastRun();
      if (run && run.id !== seen) {
        seen = run.id;
        if (!first) untracked(() => this.announce(run));
      }
      first = false;
    });
    // A drop where nothing could go starts no run: say so where it happened.
    this.queue.skippedAlone.pipe(takeUntilDestroyed()).subscribe((skip) => {
      const parts: string[] = [];
      if (skip.unopened.length > 0)
        parts.push(this.namesText('shell.uploadUnopened', skip.unopened));
      if (skip.archives.length > 0) {
        parts.push(this.namesText('shell.uploadArchives', skip.archives));
      }
      if (skip.count > 0) parts.push(this.skippedText(skip.count, skip.place));
      this.snackBar.open(parts.join(' · '), undefined, { duration: MESSAGE_MS });
    });
    // Opening the upload page shows the failures: the header need not keep pointing at them.
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe((event) => {
        const waiting = this.attention() === 'failed' || this.attention() === 'convert';
        if (event.urlAfterRedirects.startsWith('/upload') && waiting) {
          this.attention.set(null);
        }
      });
    inject(DestroyRef).onDestroy(() => this.stopTimer());
  }

  private announce(run: UploadRunResult): void {
    const failed = run.failed > 0 || run.unopened.length > 0;
    // Something on /upload waits for the caller: failures to see to, photos to make documents.
    const details = failed || run.convertible > 0;
    const parts: string[] = [];
    if (run.done > 0) parts.push(this.text('shell.uploadDone', run.done));
    else if (!details) parts.push(this.transloco.translate('shell.uploadNothingNew'));
    // A photo the caller could make a document is told apart from plain duplicates.
    const duplicates = run.duplicates - run.convertible;
    if (duplicates > 0) parts.push(this.text('shell.uploadDuplicates', duplicates));
    if (run.convertible > 0) parts.push(this.text('shell.uploadArePhotos', run.convertible));
    if (run.failed > 0) parts.push(this.text('shell.uploadFailed', run.failed));
    if (run.unopened.length > 0) parts.push(this.namesText('shell.uploadUnopened', run.unopened));
    if (run.archives.length > 0) {
      parts.push(this.namesText('shell.uploadArchives', run.archives));
    }
    if (run.skipped > 0) parts.push(this.skippedText(run.skipped, run.skippedPlace));
    // New files are private: showing them to the family, where there is somebody to show them
    // to, is offered whatever else waits.
    const share = !this.auth.personal() && run.assetIds.length > 0 && !run.shared;
    const message = parts.join(' · ');
    const goTo = () =>
      void this.router.navigateByUrl(details ? '/upload' : run.documents ? '/documents' : '/');
    const shareRun = () => void shareLastRun(this.queue, this.snackBar, this.transloco);
    if (share && details) {
      this.actions
        .open(
          message,
          [
            this.transloco.translate('shell.uploadShare'),
            this.transloco.translate('shell.uploadDetails'),
          ],
          { duration: 0 },
        )
        .subscribe((index) => (index === 0 ? shareRun() : goTo()));
    } else {
      const action = details
        ? 'shell.uploadDetails'
        : share
          ? 'shell.uploadShare'
          : 'shell.uploadShow';
      this.snackBar
        .open(message, this.transloco.translate(action), details ? {} : { duration: MESSAGE_MS })
        .onAction()
        .subscribe(() => (share ? shareRun() : goTo()));
    }

    this.stopTimer();
    this.attention.set(failed ? 'failed' : details ? 'convert' : 'done');
    if (!details) {
      this.clearTimer = setTimeout(() => {
        this.clearTimer = null;
        this.attention.set(null);
      }, FINISHED_MS);
    }
  }

  private skippedText(count: number, place: SkipPlace): string {
    return this.text(
      place === 'documents' ? 'shell.uploadSkippedDocuments' : 'shell.uploadSkipped',
      count,
    );
  }

  /** Archives nothing came of: one by its name, several counted. */
  private namesText(key: string, names: readonly string[]): string {
    return this.transloco.translate(key, { count: names.length, name: names[0] });
  }

  private text(key: string, count: number): string {
    return this.transloco.translate(key, { count });
  }

  private stopTimer(): void {
    if (this.clearTimer) clearTimeout(this.clearTimer);
    this.clearTimer = null;
  }
}
