import { Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';

/**
 * Where any page hands files to the upload queue (the upload feature subscribes), and how it
 * learns an upload finished. Lets the gallery accept dropped files without importing the
 * upload feature.
 */
/** Files handed to the queue; `kind: 'document'` uploads them as documents (PDFs and images). */
export interface UploadRequest {
  files: readonly File[];
  kind?: 'document';
}

@Injectable({ providedIn: 'root' })
export class UploadHub {
  private readonly requests$ = new Subject<UploadRequest>();
  private readonly changes = signal(0);

  /** Files handed to the queue. */
  readonly requests = this.requests$.asObservable();
  /** Bumps each time an upload reaches done or duplicate: the archive has changed. */
  readonly changed = this.changes.asReadonly();

  enqueue(files: readonly File[], options: { kind?: 'document' } = {}): void {
    if (files.length > 0) this.requests$.next({ files, ...options });
  }

  notifyChanged(): void {
    this.changes.update((n) => n + 1);
  }
}
