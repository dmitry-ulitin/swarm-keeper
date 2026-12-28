import { DestroyRef, Injectable, inject } from '@angular/core';

/**
 * Words photos are found by have changed on the server: a description was saved, or photos joined
 * an album. Whoever shows what a search found listens, as with tags (`TagEdits`) and faces
 * (`FaceChanges`), which tell of themselves.
 */
@Injectable({ providedIn: 'root' })
export class WordChanges {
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
