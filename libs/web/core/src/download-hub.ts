import { Injectable } from '@angular/core';
import { type Observable, Subject } from 'rxjs';

/** What to pack: chosen photos and videos, or every item of an album the caller sees. */
export type DownloadTarget = { assetIds: string[] } | { albumId: string };

/**
 * Where any page asks for a ZIP download (A10a); the downloads feature listens, asks Originals
 * or JPEG, and follows the export. Lets the gallery download without importing that feature.
 */
@Injectable({ providedIn: 'root' })
export class DownloadHub {
  private readonly requests$ = new Subject<DownloadTarget>();

  readonly requests: Observable<DownloadTarget> = this.requests$.asObservable();

  request(target: DownloadTarget): void {
    this.requests$.next(target);
  }
}
