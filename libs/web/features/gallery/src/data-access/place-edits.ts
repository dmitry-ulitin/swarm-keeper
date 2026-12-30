import { DestroyRef, Injectable, inject } from '@angular/core';
import { type PlaceChange, type PlacePoint, PlacesApi } from './places-api';
import { MAX_IDS, chunks, goneId } from './requests';

/** What the server did. */
export interface PlacesChanged {
  /** The photos it changed, and the place each had by hand before; null: none. */
  changed: readonly PlaceChange[];
  /** Photos that are there no more. */
  gone: readonly string[];
}

export interface PlaceOutcome {
  changes: PlacesChanged[];
  /** Photos not changed because a request failed. */
  left: string[];
  failed: boolean;
}

export type PlaceListener = (change: PlacesChanged) => void;

/**
 * Changes of places on their way to the server, one after another. Whoever shows photos listens,
 * as with tags (`TagEdits`), and is told what the server has done.
 */
@Injectable({ providedIn: 'root' })
export class PlaceEdits {
  private readonly api = inject(PlacesApi);
  private readonly listeners = new Set<PlaceListener>();
  private queue: Promise<unknown> = Promise.resolve();

  /** Until the caller's injection context is destroyed. */
  listen(listener: PlaceListener): void {
    this.listeners.add(listener);
    inject(DestroyRef).onDestroy(() => this.listeners.delete(listener));
  }

  /** Gives photos a place; null takes away the one given by hand. MAX_IDS a request. Never rejects. */
  change(
    ids: readonly string[],
    place: PlacePoint | null,
    onlyMissing: boolean,
  ): Promise<PlaceOutcome> {
    const requests = chunks(ids, MAX_IDS).map((part) => [{ ids: part, place }]);
    return this.enqueue(requests, onlyMissing);
  }

  /** Gives every photo the place it had. False when some could not be put back. */
  async undo(changes: readonly PlacesChanged[]): Promise<boolean> {
    // What one request changed fits one request.
    const requests = changes.map(({ changed }) => [...changed]).filter(({ length }) => length > 0);
    return !(await this.enqueue(requests, false)).failed;
  }

  private enqueue(requests: PlaceChange[][], onlyMissing: boolean): Promise<PlaceOutcome> {
    const sent = this.queue.then(() => this.send(requests, onlyMissing));
    this.queue = sent;
    return sent;
  }

  private async send(requests: PlaceChange[][], onlyMissing: boolean): Promise<PlaceOutcome> {
    const changes: PlacesChanged[] = [];
    const did = (one: PlacesChanged) => {
      if (one.changed.length + one.gone.length === 0) return;
      changes.push(one);
      for (const listener of [...this.listeners]) listener(one);
    };
    for (const [index, request] of requests.entries()) {
      let left = request;
      while (left.length > 0) {
        try {
          const { changed } = await this.api.change(left, onlyMissing);
          did({ changed, gone: [] });
          break;
        } catch (failure) {
          const gone = goneId(failure);
          if (gone === null || !idsOf(left).includes(gone)) {
            const rest = [left, ...requests.slice(index + 1)];
            return { changes, left: rest.flatMap(idsOf), failed: true };
          }
          left = left
            .map(({ ids, place }) => ({ ids: ids.filter((id) => id !== gone), place }))
            .filter(({ ids }) => ids.length > 0);
          did({ changed: [], gone: [gone] });
        }
      }
    }
    return { changes, left: [], failed: false };
  }
}

const idsOf = (changes: readonly PlaceChange[]): string[] => changes.flatMap(({ ids }) => ids);
