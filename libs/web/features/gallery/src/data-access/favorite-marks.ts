import { DestroyRef, Injectable, inject } from '@angular/core';
import { MAX_IDS, chunks, goneId } from './requests';
import { TimelineApi } from './timeline-api';

/**
 * `shown`: pressed, not sent yet; `saved`; `undone`: refused, and `favorite` is what the server
 * has; `gone`: there are no such photos any more.
 */
export type FavoriteStep = 'shown' | 'saved' | 'undone' | 'gone';
export type FavoriteListener = (
  ids: readonly string[],
  favorite: boolean,
  step: FavoriteStep,
) => void;

/**
 * The caller's marks of favorites on their way to the server. Whoever shows photos listens, so a
 * star looks the same on a tile, in an album and in the viewer. Requests go one after another:
 * pressed several times, a star ends as it was pressed last.
 */
@Injectable({ providedIn: 'root' })
export class FavoriteMarks {
  private readonly api = inject(TimelineApi);
  private readonly listeners = new Set<FavoriteListener>();
  private queue: Promise<unknown> = Promise.resolve();
  private presses = 0;
  /** Photos with marks on their way: the last press on each, what it asks for, and what the server has. */
  private readonly pending = new Map<
    string,
    { press: number; favorite: boolean; saved: boolean }
  >();

  /** Until the caller's injection context is destroyed. */
  listen(listener: FavoriteListener): void {
    this.listeners.add(listener);
    inject(DestroyRef).onDestroy(() => this.listeners.delete(listener));
  }

  /**
   * Marks photos that are not `favorite` yet: shows it at once, then sends it. Returns the ids
   * saved. A failure rethrows, once those not saved are `undone`.
   */
  set(ids: readonly string[], favorite: boolean): Promise<string[]> {
    if (ids.length === 0) return Promise.resolve([]);
    const press = ++this.presses;
    for (const id of ids) {
      const saved = this.pending.get(id)?.saved ?? !favorite;
      this.pending.set(id, { press, favorite, saved });
    }
    this.tell(ids, favorite, 'shown');
    const sent = this.queue.then(() => this.send(ids, favorite, press));
    this.queue = sent.catch(() => undefined);
    return sent;
  }

  /** A photo as just read, with the star that is on its way to the server, if any. */
  current<T extends { id: string; favorite: boolean }>(photo: T): T {
    const mark = this.pending.get(photo.id);
    return mark && mark.favorite !== photo.favorite ? { ...photo, favorite: mark.favorite } : photo;
  }

  private async send(ids: readonly string[], favorite: boolean, press: number): Promise<string[]> {
    const saved: string[] = [];
    const parts = chunks(ids, MAX_IDS);
    for (const [index, part] of parts.entries()) {
      let left = part;
      while (left.length > 0) {
        try {
          await this.api.setFavorite(left, favorite);
          saved.push(...left);
          this.save(left, favorite, press);
          break;
        } catch (failure) {
          const gone = goneId(failure);
          if (gone === null || !left.includes(gone)) {
            this.undo([...left, ...parts.slice(index + 1).flat()], press);
            throw failure;
          }
          left = left.filter((id) => id !== gone);
          this.finish([gone], press);
          this.tell([gone], favorite, 'gone');
        }
      }
    }
    return saved;
  }

  private save(ids: readonly string[], favorite: boolean, press: number): void {
    for (const id of ids) {
      const mark = this.pending.get(id);
      if (mark) mark.saved = favorite;
    }
    this.tell(this.finish(ids, press), favorite, 'saved');
  }

  private undo(ids: readonly string[], press: number): void {
    const has = new Map(ids.map((id) => [id, this.pending.get(id)?.saved]));
    const last = this.finish(ids, press);
    for (const favorite of [true, false]) {
      const back = last.filter((id) => has.get(id) === favorite);
      this.tell(back, favorite, 'undone');
    }
  }

  /** Forgets those of `ids` nobody has pressed again since, and returns them. */
  private finish(ids: readonly string[], press: number): string[] {
    const last = ids.filter((id) => this.pending.get(id)?.press === press);
    for (const id of last) this.pending.delete(id);
    return last;
  }

  private tell(ids: readonly string[], favorite: boolean, step: FavoriteStep): void {
    if (ids.length === 0) return;
    for (const listener of [...this.listeners]) listener(ids, favorite, step);
  }
}
