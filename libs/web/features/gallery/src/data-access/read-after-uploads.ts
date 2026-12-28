import { DestroyRef, effect, inject, untracked } from '@angular/core';
import { UploadHub } from '@swarm-keeper/web-core';
import { REFRESH_MS } from './timeline.store';

/**
 * A file is uploaded before it is read: until then it has no preview and no place, and stands
 * under the date of the upload. So the archive is read again this long after the last upload, in ms.
 */
const SETTLE_MS = [5_000, 15_000, 45_000];

/**
 * Calls `read` when an upload has finished, now and while its files are being processed, at most
 * every `REFRESH_MS`. Call it in an injection context.
 */
export function readAfterUploads(read: () => void): void {
  const hub = inject(UploadHub);
  let lastRefresh = Number.NEGATIVE_INFINITY;
  let trailing: ReturnType<typeof setTimeout> | null = null;
  let settling: ReturnType<typeof setTimeout>[] = [];

  function refresh(): void {
    const wait = lastRefresh + REFRESH_MS - Date.now();
    if (wait <= 0) {
      lastRefresh = Date.now();
      read();
    } else {
      trailing ??= setTimeout(() => {
        trailing = null;
        lastRefresh = Date.now();
        read();
      }, wait);
    }
  }
  const stopSettling = () => settling.forEach((timer) => clearTimeout(timer));

  let first = true;
  effect(() => {
    hub.changed();
    // Nothing has been uploaded yet on the first run.
    if (first) {
      first = false;
      return;
    }
    untracked(() => {
      stopSettling();
      settling = SETTLE_MS.map((ms) => setTimeout(refresh, ms));
      refresh();
    });
  });
  inject(DestroyRef).onDestroy(() => {
    stopSettling();
    if (trailing) clearTimeout(trailing);
  });
}
