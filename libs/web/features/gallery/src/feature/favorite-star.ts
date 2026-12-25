import { Injectable, inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService } from '@jsverse/transloco';
import { FavoriteMarks } from '../data-access';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.favorites.removed, gallery.favorites.failed, gallery.trash.undo)
 */

/** The messages, with an Undo or not, stay this long (as on the timeline). */
const SNACK_MS = 8000;

/**
 * The star as the pages press it. It answers by itself; a message comes only when a mark fails,
 * or when photos leave the page's filter with it (`undo`) and may be wanted back.
 */
@Injectable({ providedIn: 'root' })
export class FavoriteStar {
  private readonly marks = inject(FavoriteMarks);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);
  /** Takes away the offer to undo, if there is one. */
  private withdraw: (() => void) | null = null;

  /** Marks `ids`, or takes the marks off. The offer to undo shows at once, like the star. */
  async set(ids: readonly string[], favorite: boolean, undo: boolean): Promise<void> {
    if (undo) this.offer(ids);
    else {
      this.withdraw?.();
      this.withdraw = null;
    }
    await this.finish(this.marks.set(ids, favorite));
  }

  /** The same for a selection: `run` marks it and returns the ids that changed. */
  async forSelection(
    run: () => Promise<string[]>,
    favorite: boolean,
    undo: boolean,
  ): Promise<void> {
    const ids = await this.finish(run());
    if (undo && !favorite && ids.length > 0) this.offer(ids);
  }

  /** The ids saved; says so when there are none. */
  private async finish(marking: Promise<string[]>): Promise<string[]> {
    const ids = await marking.catch(() => []);
    if (ids.length === 0) {
      this.snackBar.open(this.text('gallery.favorites.failed'), undefined, {
        duration: SNACK_MS,
      });
    }
    return ids;
  }

  /** A scoped key; the keys are listed at the top for transloco-keys-manager. */
  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }

  private offer(ids: readonly string[]): void {
    const message = this.snackBar.open(
      this.text('gallery.favorites.removed', { count: ids.length }),
      this.text('gallery.trash.undo'),
      { duration: SNACK_MS },
    );
    this.withdraw = () => message.dismiss();
    message.onAction().subscribe(() => {
      this.withdraw = null;
      void this.set(ids, true, false);
    });
  }
}
