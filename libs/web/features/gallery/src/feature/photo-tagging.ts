import { Injectable, inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService } from '@jsverse/transloco';
import { type TagChange, TagEdits, type TagOutcome, type TagsChanged } from '../data-access';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.tagging.saved, gallery.tagging.full, gallery.tagging.failed, gallery.tagging.undoFailed, gallery.trash.undo)
 */

/** The messages, with an Undo or not, stay this long (as on the timeline). */
const SNACK_MS = 8000;

/**
 * Changes of tags as the pages make them: says so when one fails, and offers to undo it. It
 * outlives the page, so an answer that comes late is about the photos it was asked for.
 */
@Injectable({ providedIn: 'root' })
export class PhotoTagging {
  private readonly edits = inject(TagEdits);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);

  /** Changes one photo's tags; says so when it fails, and offers Undo when `offerUndo`. */
  async one(id: string, change: TagChange, offerUndo: boolean): Promise<void> {
    const { changes, failure } = await this.edits.change([id], change);
    if (failure) this.refused(failure);
    else if (offerUndo) this.offer(changes);
  }

  private refused(failure: NonNullable<TagOutcome['failure']>): void {
    this.say(failure === 'TOO_MANY_TAGS' ? 'gallery.tagging.full' : 'gallery.tagging.failed');
  }

  /** Offers to take back `changes`, if they changed anything. */
  private offer(changes: readonly TagsChanged[]): void {
    const photos = new Set(
      changes.flatMap(({ added, removed }) => [...added, ...removed].flatMap(({ ids }) => ids)),
    );
    if (photos.size === 0) return;
    this.snackBar
      .open(
        this.text('gallery.tagging.saved', { count: photos.size }),
        this.text('gallery.trash.undo'),
        { duration: SNACK_MS },
      )
      .onAction()
      .subscribe(async () => {
        if (!(await this.edits.undo(changes))) this.say('gallery.tagging.undoFailed');
      });
  }

  private say(key: string): void {
    this.snackBar.open(this.text(key), undefined, { duration: SNACK_MS });
  }

  /** A scoped key; the keys are listed at the top for transloco-keys-manager. */
  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}
