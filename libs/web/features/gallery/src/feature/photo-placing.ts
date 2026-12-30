import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import {
  MAX_IDS,
  type NamedSpot,
  PlaceEdits,
  type PlaceSuggestion,
  PlacesApi,
  type PlacesChanged,
  chunks,
} from '../data-access';
import { PlaceDialog, type PlaceDialogData, type PlaceDialogResult } from './place.dialog';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.placing.saved, gallery.placing.partly, gallery.placing.failed,
 *   gallery.placing.undoFailed, gallery.trash.undo)
 */

/** The messages, with an Undo or not, stay this long (as on the timeline). */
const SNACK_MS = 8000;
/** As many suggestions as the server gives for one request. */
const MAX_SUGGESTIONS = 3;

/**
 * Gives photos a place as the pages ask for it: the dialog, the change, its message with Undo. It
 * outlives the page, so an answer that comes late is about the photos it was asked for.
 */
@Injectable({ providedIn: 'root' })
export class PhotoPlacing {
  private readonly edits = inject(PlaceEdits);
  private readonly api = inject(PlacesApi);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);
  /** The dialog is open or about to be: pressed again, nothing opens twice. */
  private asking = false;

  /**
   * `now`: where the one photo is. `still`: whether the photos are still what one looks at; when
   * they are not by the time the dialog could open, it would be about others than it seems, and
   * does not. The ids that are done with; [] when cancelled.
   */
  async open(
    ids: readonly string[],
    now: NamedSpot | null = null,
    still: () => boolean = () => true,
  ): Promise<string[]> {
    if (this.asking || ids.length === 0) return [];
    this.asking = true;
    let answer: PlaceDialogResult;
    try {
      answer = await this.ask(ids, now, still);
    } finally {
      this.asking = false;
    }
    if (!answer) return [];
    const { changes, left, failed } = await this.edits.change(
      ids,
      answer.place,
      answer.onlyMissing,
    );
    this.tell(changes, failed ? left.length : 0);
    const undone = new Set(left);
    return ids.filter((id) => !undone.has(id));
  }

  private async ask(
    ids: readonly string[],
    now: NamedSpot | null,
    still: () => boolean,
  ): Promise<PlaceDialogResult> {
    // Without it a place can still be given.
    const known = await this.summary(ids).catch(() => ({
      placed: ids.length > 1 ? null : now ? 1 : 0,
      ...{ byHand: 0, suggestions: [] },
    }));
    if (!still()) return undefined;
    return firstValueFrom(
      this.dialog
        .open<PlaceDialog, PlaceDialogData, PlaceDialogResult>(PlaceDialog, {
          data: { count: ids.length, now, ...known },
          panelClass: 'sk-full-dialog',
          // Not the field, whose keyboard would cover the map on a phone.
          autoFocus: 'dialog',
        })
        .afterClosed(),
    );
  }

  private async summary(
    ids: readonly string[],
  ): Promise<Pick<PlaceDialogData, 'placed' | 'byHand' | 'suggestions'>> {
    let [placed, byHand] = [0, 0];
    const suggestions: PlaceSuggestion[] = [];
    for (const part of chunks(ids, MAX_IDS)) {
      const answer = await this.api.summary(part);
      placed += answer.placed;
      byHand += answer.byHand;
      suggestions.push(...answer.suggestions);
    }
    return { placed, byHand, suggestions: nearest(suggestions) };
  }

  /** Says how many places are changed, and how many could not be, and offers to take back what is. */
  private tell(changes: readonly PlacesChanged[], left: number): void {
    const count = changes.reduce(
      (sum, { changed }) => sum + changed.reduce((n, { ids }) => n + ids.length, 0),
      0,
    );
    if (count === 0) {
      if (left > 0) this.say('gallery.placing.failed');
      return;
    }
    this.snackBar
      .open(
        left > 0
          ? this.text('gallery.placing.partly', { count, left })
          : this.text('gallery.placing.saved', { count }),
        this.text('gallery.trash.undo'),
        { duration: SNACK_MS },
      )
      .onAction()
      .subscribe(async () => {
        if (!(await this.edits.undo(changes))) this.say('gallery.placing.undoFailed');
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

/** Those of all the requests, each place once. */
function nearest(all: readonly PlaceSuggestion[]): PlaceSuggestion[] {
  const places = new Map<string, PlaceSuggestion>();
  for (const one of all.toSorted((a, b) => a.minutes - b.minutes)) {
    const { town, region, country, latitude, longitude } = one;
    // Without a town, points some 10 km from each other are one place.
    const key = JSON.stringify(
      town ? [town, region, country] : [latitude.toFixed(1), longitude.toFixed(1)],
    );
    if (!places.has(key)) places.set(key, one);
  }
  return [...places.values()].slice(0, MAX_SUGGESTIONS);
}
