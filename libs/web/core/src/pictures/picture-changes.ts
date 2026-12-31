import { DestroyRef, Injectable, inject } from '@angular/core';
import type { Edits } from '@swarm-keeper/api-client';

/** An asset shows another picture. */
export interface PictureChange {
  id: string;
  edits: Edits;
}

/** Tells whoever lists or shows pictures that one was turned (`PictureTurns`), once it is loaded. */
@Injectable({ providedIn: 'root' })
export class PictureChanges {
  private readonly listeners = new Set<(change: PictureChange) => void>();

  /** Until the caller's injection context is destroyed. */
  listen(listener: (change: PictureChange) => void): void {
    this.listeners.add(listener);
    inject(DestroyRef).onDestroy(() => this.listeners.delete(listener));
  }

  tell(change: PictureChange): void {
    for (const listener of [...this.listeners]) listener(change);
  }
}
