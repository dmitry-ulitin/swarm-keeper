import { InjectionToken } from '@angular/core';

/** A file the queue can upload, taken out of wherever it is only when its turn comes. */
export interface UploadSource {
  /** Without folders. */
  name: string;
  /** As the browser says; nobody says it for a file in a ZIP. */
  type?: string;
  size: number;
  modifiedAt: Date | null;
  open(): Promise<File>;
}

/** The files inside a ZIP; rejects when it cannot be opened. */
export type ReadZip = (file: File) => Promise<UploadSource[]>;

/** Reads a ZIP. The library behind it loads with the first ZIP, not with the app. */
export const ZIP_READER = new InjectionToken<ReadZip>('ZIP_READER', {
  providedIn: 'root',
  factory: () => async (file) => (await import('./zip')).readZip(file),
});

/** An entry that cannot be taken out of its ZIP. */
export class ZipEntryError extends Error {
  override readonly name = 'ZipEntryError';
}
