import { DestroyRef, Injectable, inject } from '@angular/core';

/** `people`: who is named on the photo now (ids); null: that is not known here. */
export type FaceListener = (assetId: string, people: readonly string[] | null) => void;

/**
 * Answers about faces the server has taken, and what Undo took back. Whoever shows photos of
 * certain people listens, as with favorites (`FavoriteMarks`).
 */
@Injectable({ providedIn: 'root' })
export class FaceChanges {
  private readonly listeners = new Set<FaceListener>();

  /** Until the caller's injection context is destroyed. */
  listen(listener: FaceListener): void {
    this.listeners.add(listener);
    inject(DestroyRef).onDestroy(() => this.listeners.delete(listener));
  }

  tell(assetId: string, people: readonly string[] | null): void {
    for (const listener of [...this.listeners]) listener(assetId, people);
  }
}
