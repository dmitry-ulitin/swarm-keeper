import { type DestroyRef, Injectable, computed, signal } from '@angular/core';
import { Subject } from 'rxjs';

/** Files handed to the queue; `kind: 'document'` uploads them as documents (PDFs and images). */
export interface UploadRequest {
  files: readonly File[];
  kind?: 'document';
  /**
   * The queue says how many files it took, once it knows: a ZIP counts by the files inside it.
   * The rest were skipped.
   */
  taken?: (count: Promise<number>) => void;
  /**
   * For pictures that go into a document: the queue says what each file it took became, in order,
   * once all are through; null for one that failed, was dropped, or is not known yet.
   */
  assets?: (ids: Promise<(string | null)[]>) => void;
  /** And what one of them became later: it was tried again, or its check took long. */
  late?: (assetId: string) => void;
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
  /** Documents pages on screen: one may appear before the last one is gone. */
  private readonly documentPages = signal(0);

  /** Files handed to the queue. */
  readonly requests = this.requests$.asObservable();
  /** Bumps each time an upload reaches done or duplicate: the archive has changed. */
  readonly changed = this.changes.asReadonly();
  /** What the header's Upload makes here: documents while a documents page is shown. */
  readonly pageKind = computed<'document' | undefined>(() =>
    this.documentPages() > 0 ? 'document' : undefined,
  );

  /** A documents page calls this: the header's Upload makes documents until `ref` is destroyed. */
  uploadDocumentsHere(ref: DestroyRef): void {
    this.documentPages.update((n) => n + 1);
    ref.onDestroy(() => this.documentPages.update((n) => n - 1));
  }

  /** Hands `files` to the queue; answers how many it took (all, when no queue says). */
  enqueue(files: readonly File[], options: { kind?: 'document' } = {}): Promise<number> {
    let taken = Promise.resolve(files.length);
    if (files.length === 0) return taken;
    this.requests$.next({ files, ...options, taken: (count) => (taken = count) });
    return taken;
  }

  /**
   * Uploads pictures as documents, to be pages of one; answers their ids (see `assets`), and tells
   * `late` of those it said null for that are through after all.
   */
  uploadPages(
    files: readonly File[],
    late?: (assetId: string) => void,
  ): Promise<(string | null)[]> {
    let ids: Promise<(string | null)[]> = Promise.resolve(files.map(() => null));
    if (files.length === 0) return ids;
    this.requests$.next({ files, kind: 'document', assets: (told) => (ids = told), late });
    return ids;
  }

  notifyChanged(): void {
    this.changes.update((n) => n + 1);
  }
}
