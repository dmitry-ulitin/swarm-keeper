import type { MatSnackBar } from '@angular/material/snack-bar';
import type { TranslocoService } from '@jsverse/transloco';
import type { UploadQueue } from '../data-access';

/** The shared-run snack-bar, with its Undo, stays this long (as on the timeline). */
export const SHARED_MS = 8000;

/**
 * Keys used here, listed for transloco-keys-manager:
 * t(shell.uploadShared, shell.uploadUndo, shell.uploadShareFailed)
 */

/** Shows the queue's last run to the family and says so, with an Undo that makes it private. */
export async function shareLastRun(
  queue: Pick<UploadQueue, 'shareLastRun' | 'unshare'>,
  snackBar: MatSnackBar,
  transloco: TranslocoService,
): Promise<void> {
  const failed = () =>
    snackBar.open(transloco.translate('shell.uploadShareFailed'), undefined, {
      duration: SHARED_MS,
    });
  let changed: string[];
  try {
    changed = await queue.shareLastRun();
  } catch {
    failed();
    return;
  }
  if (changed.length === 0) return;
  snackBar
    .open(
      transloco.translate('shell.uploadShared', { count: changed.length }),
      transloco.translate('shell.uploadUndo'),
      { duration: SHARED_MS },
    )
    .onAction()
    .subscribe(() => void queue.unshare(changed).catch(failed));
}
