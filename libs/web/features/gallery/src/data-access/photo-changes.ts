import { DestroyRef, Injectable, inject } from '@angular/core';

/**
 * Photos have left the timeline on the server or come back to it: moved to the trash or restored,
 * made a document or a photo again, shown to the family or hidden from it. Whoever counts photos
 * without listing them (the map) listens; stars, tags, places, faces and words tell of themselves
 * (`FavoriteMarks`, `TagEdits`, `PlaceEdits`, `FaceChanges`, `WordChanges`).
 */
@Injectable({ providedIn: 'root' })
export class PhotoChanges {
  private readonly listeners = new Set<() => void>();

  /** Until the caller's injection context is destroyed. */
  listen(listener: () => void): void {
    this.listeners.add(listener);
    inject(DestroyRef).onDestroy(() => this.listeners.delete(listener));
  }

  tell(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
