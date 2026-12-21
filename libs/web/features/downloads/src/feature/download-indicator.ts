import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar, type MatSnackBarRef } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import type { Export } from '../data-access';
import { DownloadHub } from '@swarm-keeper/web-core';
import { concatMap } from 'rxjs';
import { ExportQueue } from '../data-access';
import { ExportSnack } from '../ui';
import { DownloadDialog, type DownloadDialogData } from './download.dialog';

/** How long the note of a finished export stays. */
export const NOTE_MS = 8000;

/**
 * Mounted once in the shell, renders nothing in place. Answers every download request with the
 * dialog (one at a time) and hands what it creates to the queue; keeps one snack-bar open while
 * the queue has something to show, and lets a finished note go after a while.
 */
@Component({
  selector: 'sk-download-indicator',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DownloadIndicator {
  private readonly queue = inject(ExportQueue);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly router = inject(Router);
  private snack: MatSnackBarRef<ExportSnack> | null = null;
  private dismissTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DownloadHub)
      .requests.pipe(
        concatMap((target) =>
          this.dialog
            .open<DownloadDialog, DownloadDialogData, Export>(DownloadDialog, {
              data: { target },
              autoFocus: 'dialog',
            })
            .afterClosed(),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((created) => {
        if (created) this.queue.track(created);
      });

    effect(() => {
      const current = this.queue.current();
      untracked(() => this.show(current));
    });

    inject(DestroyRef).onDestroy(() => {
      this.clearTimer();
      this.snack?.dismiss();
    });
  }

  private show(current: Export | null): void {
    this.clearTimer();
    if (!current) {
      this.snack?.dismiss();
      this.snack = null;
      return;
    }
    if (!this.snack) {
      const ref = this.snackBar.openFromComponent(ExportSnack, {
        data: {
          export: this.queue.current,
          cancel: () => {
            const id = this.queue.current()?.id;
            if (id) void this.queue.cancel(id);
          },
          open: () => {
            const id = this.queue.current()?.id;
            if (id) this.queue.dismiss(id);
            void this.router.navigateByUrl('/settings/downloads');
          },
        },
      });
      ref.afterDismissed().subscribe(() => {
        if (this.snack === ref) this.snack = null;
      });
      this.snack = ref;
    }
    if (current.status !== 'queued' && current.status !== 'building') {
      const id = current.id;
      this.dismissTimer = setTimeout(() => this.queue.dismiss(id), NOTE_MS);
    }
  }

  private clearTimer(): void {
    if (this.dismissTimer !== null) clearTimeout(this.dismissTimer);
    this.dismissTimer = null;
  }
}
