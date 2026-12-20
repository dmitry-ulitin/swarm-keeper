import { Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';

/** Files handed to the queue; `kind: 'document'` uploads them as documents (PDFs and images). */
export interface UploadRequest {
  files: readonly File[];
  kind?: 'document';
  /** The queue says how many of `files` it took; the rest were skipped. */
  taken?: (count: number) => void;
}

/**
 * Where any page hands files to the upload queue (the upload feature subscribes), and how it
 * learns an upload finished. Lets the gallery accept dropped files without importing the
 * upload feature.
 */
@Injectable({ providedIn: 'root' })
export class UploadHub {
  private readonly requests$ = new Subject<UploadRequest>();
  private readonly changes = signal(0);

  /** Files handed to the queue. */
  readonly requests = this.requests$.asObservable();
  /** Bumps each time an upload reaches done or duplicate: the archive has changed. */
  readonly changed = this.changes.asReadonly();

  /** Hands `files` to the queue; answers how many it took (all, when no queue says). */
  enqueue(files: readonly File[], options: { kind?: 'document' } = {}): number {
    if (files.length === 0) return 0;
    let taken = files.length;
    this.requests$.next({ files, ...options, taken: (count) => (taken = count) });
    return taken;
  }

  notifyChanged(): void {
    this.changes.update((n) => n + 1);
  }
}
