import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService } from '@jsverse/transloco';
import { TagsApi } from '@swarm-keeper/web-core';
import { sameTag } from '@swarm-keeper/web-ui';
import { firstValueFrom } from 'rxjs';
import {
  MAX_IDS,
  type TagChange,
  TagEdits,
  type TagOutcome,
  type TagsChanged,
  chunks,
} from '../data-access';
import { TagsDialog, type TagsDialogData, type TagsDialogResult } from '../ui';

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
  private readonly api = inject(TagsApi);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);
  /** The tags of a selection are being asked about: pressed again, nothing opens twice. */
  private asking = false;

  /** Changes one photo's tags; false and a message when it fails; offers Undo when `offerUndo`. */
  async one(id: string, change: TagChange, offerUndo: boolean): Promise<boolean> {
    const { changes, failure } = await this.edits.change([id], change);
    if (failure || offerUndo) this.tell(changes, failure);
    return failure === null;
  }

  /** The dialog, the change, its message with Undo. The ids that are done with; [] when cancelled. */
  async selection(ids: readonly string[]): Promise<string[]> {
    if (this.asking || ids.length === 0) return [];
    this.asking = true;
    let answer: TagsDialogResult;
    try {
      answer = await this.ask(ids);
    } catch {
      this.say('gallery.tagging.failed');
      return [];
    } finally {
      this.asking = false;
    }
    if (!answer) return [];
    const { changes, left, failure } = await this.edits.change(ids, answer);
    this.tell(changes, failure);
    const undone = new Set(left);
    return ids.filter((id) => !undone.has(id));
  }

  private async ask(ids: readonly string[]): Promise<TagsDialogResult> {
    const [tags, inUse] = await Promise.all([
      this.count(ids),
      // Without them only the suggestions are missing.
      this.api.list().catch(() => ({ tags: [] })),
    ]);
    const data = { count: ids.length, tags, suggestions: inUse.tags.map(({ name }) => name) };
    return firstValueFrom(
      this.dialog
        .open<TagsDialog, TagsDialogData, TagsDialogResult>(TagsDialog, {
          data,
          // Not the first cross, nor the field, whose list would cover the tags.
          autoFocus: 'dialog',
        })
        .afterClosed(),
    );
  }

  /** The tags on `ids` and on how many of them each is, most used first. */
  private async count(ids: readonly string[]): Promise<{ name: string; count: number }[]> {
    const all: { name: string; count: number }[] = [];
    for (const part of chunks(ids, MAX_IDS)) {
      for (const { name, count } of (await this.api.counts(part)).tags) {
        const known = all.find((tag) => sameTag(tag.name, name));
        if (known) known.count += count;
        else all.push({ name, count });
      }
    }
    return all.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  /** Says that the tags are changed, or why not all are, and offers to take back what is. */
  private tell(changes: readonly TagsChanged[], failure: TagOutcome['failure']): void {
    const why = failure === 'TOO_MANY_TAGS' ? 'gallery.tagging.full' : 'gallery.tagging.failed';
    const photos = new Set(
      changes.flatMap(({ added, removed }) => [...added, ...removed].flatMap(({ ids }) => ids)),
    );
    if (photos.size === 0) {
      if (failure) this.say(why);
      return;
    }
    this.snackBar
      .open(
        failure ? this.text(why) : this.text('gallery.tagging.saved', { count: photos.size }),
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
