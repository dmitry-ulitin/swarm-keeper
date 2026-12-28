import { DestroyRef, Injectable, inject } from '@angular/core';
import type { TagChangeResult } from '@swarm-keeper/api-client';
import { TagsApi } from '@swarm-keeper/web-core';
import { MAX_IDS, chunks, goneId } from './requests';

export interface TagChange {
  add: readonly string[];
  remove: readonly string[];
}

/** What the server did. `gone`: photos that are there no more. */
export interface TagsChanged extends TagChangeResult {
  gone: readonly string[];
}

export interface TagOutcome {
  changes: TagsChanged[];
  /** Photos not changed because a request failed. */
  left: string[];
  failure: 'TOO_MANY_TAGS' | 'FAILED' | null;
}

export type TagListener = (change: TagsChanged) => void;

/**
 * Changes of tags on their way to the server. Whoever shows photos listens, as with favorites
 * (`FavoriteMarks`), but is told only what the server has done. Changes go one after another, so
 * a tag added and taken off again ends as it was asked last.
 */
@Injectable({ providedIn: 'root' })
export class TagEdits {
  private readonly api = inject(TagsApi);
  private readonly listeners = new Set<TagListener>();
  private queue: Promise<unknown> = Promise.resolve();

  /** Until the caller's injection context is destroyed. */
  listen(listener: TagListener): void {
    this.listeners.add(listener);
    inject(DestroyRef).onDestroy(() => this.listeners.delete(listener));
  }

  /** One request at a time over all calls, MAX_IDS each. Never rejects. */
  change(ids: readonly string[], change: TagChange): Promise<TagOutcome> {
    if (ids.length === 0 || change.add.length + change.remove.length === 0) {
      return Promise.resolve({ changes: [], left: [], failure: null });
    }
    const sent = this.queue.then(() => this.send(ids, change));
    this.queue = sent;
    return sent;
  }

  /** Puts back the tags every photo had. False when some could not be. */
  async undo(changes: readonly TagsChanged[]): Promise<boolean> {
    // What was added goes first, so that no photo has too many tags on the way.
    const steps = [
      ...byName(changes.flatMap(({ added }) => added)).map(([name, ids]) =>
        this.change(ids, { add: [], remove: [name] }),
      ),
      ...byName(changes.flatMap(({ removed }) => removed)).map(([name, ids]) =>
        this.change(ids, { add: [name], remove: [] }),
      ),
    ];
    return (await Promise.all(steps)).every(({ failure }) => failure === null);
  }

  private async send(ids: readonly string[], change: TagChange): Promise<TagOutcome> {
    const changes: TagsChanged[] = [];
    const did = (one: TagsChanged) => {
      if (one.added.length + one.removed.length + one.gone.length === 0) return;
      changes.push(one);
      for (const listener of [...this.listeners]) listener(one);
    };
    const parts = chunks(ids, MAX_IDS);
    for (const [index, part] of parts.entries()) {
      let left = part;
      while (left.length > 0) {
        let answer: TagChangeResult;
        try {
          answer = await this.api.change(left, change);
        } catch (failure) {
          const gone = goneId(failure);
          if (gone === null || !left.includes(gone)) {
            return {
              changes,
              left: [...left, ...parts.slice(index + 1).flat()],
              failure: tooMany(failure) ? 'TOO_MANY_TAGS' : 'FAILED',
            };
          }
          left = left.filter((id) => id !== gone);
          did({ added: [], removed: [], gone: [gone] });
          continue;
        }
        did({ ...answer, gone: [] });
        break;
      }
    }
    return { changes, left: [], failure: null };
  }
}

const tooMany = (failure: unknown) =>
  (failure as { error?: { code?: string } } | null)?.error?.code === 'TOO_MANY_TAGS';

function byName(links: readonly { name: string; ids: readonly string[] }[]): [string, string[]][] {
  const names = new Map<string, string[]>();
  for (const { name, ids } of links) names.set(name, [...(names.get(name) ?? []), ...ids]);
  return [...names];
}
