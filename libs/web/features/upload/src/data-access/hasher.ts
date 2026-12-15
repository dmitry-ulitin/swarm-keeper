import { Injectable, InjectionToken, inject } from '@angular/core';

/** SHA-256 of a file, as lowercase hex. */
export interface Hasher {
  hash(file: File, onProgress: (read: number) => void): Promise<string>;
}

type Reply = { read: number } | { hex: string } | { error: string };

/**
 * Hashes in a Web Worker (`hash-wasm`), reading the file in chunks, so a 4 GB video never
 * freezes the tab. One worker, one file at a time; the queue serialises calls.
 */
@Injectable({ providedIn: 'root' })
export class WorkerHasher implements Hasher {
  private worker: Worker | null = null;

  hash(file: File, onProgress: (read: number) => void): Promise<string> {
    this.worker ??= new Worker(new URL('./sha256.worker', import.meta.url), { type: 'module' });
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if ('read' in data) onProgress(data.read);
        else if ('hex' in data) resolve(data.hex);
        else reject(new Error(data.error));
      };
      worker.onerror = (event) => reject(new Error(event.message));
      worker.postMessage({ file });
    });
  }
}

export const HASHER = new InjectionToken<Hasher>('HASHER', {
  providedIn: 'root',
  factory: () => inject(WorkerHasher),
});
