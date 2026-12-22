import type { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import yazl from 'yazl';
import { type BlobStorage, isMissing } from '../storage/index.js';

/** A storage call failed: the export fails with STORAGE_FAILED on its last attempt. */
export class StorageFailure extends Error {
  constructor(override readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

/**
 * The requester cancelled (or deleted) the export while it was being built, or a newer attempt
 * took it over: this attempt stops and removes only its own object.
 */
export class Cancelled extends Error {}

/** pg-boss gave up on this attempt (it expired): it stops between files like a failure. */
export class Expired extends Error {
  constructor() {
    super('the job expired');
  }
}

/** An object to pack, or null when its bytes are gone. */
export async function openSource(storage: BlobStorage, key: string): Promise<Readable | null> {
  try {
    return await storage.read(key);
  } catch (error) {
    if (isMissing(error)) return null;
    throw new StorageFailure(error);
  }
}

/** One stored (uncompressed) ZIP streamed into storage under `key` while files are added. */
export class ZipUpload {
  private readonly zip = new yazl.ZipFile();
  private readonly output = this.zip.outputStream as unknown as Readable;
  private readonly upload: Promise<{ size: number }>;
  private readonly uploadFailed: Promise<never>;

  constructor(
    private readonly storage: BlobStorage,
    private readonly key: string,
  ) {
    // Destroying the output with an error (`abort`) must never be an uncaught 'error' event,
    // which ends the process: storage that already failed has stopped listening.
    this.output.on('error', () => undefined);
    this.upload = storage.putStream(key, this.output, 'application/zip').catch((error: unknown) => {
      throw new StorageFailure(error);
    });
    // A failed or cancelled build destroys the stream: the upload is aborted, never completed.
    this.upload.catch(() => undefined);
    // Storage that stops reading stops the files too: every wait on a file also ends when the
    // upload fails, or the attempt would hang with a paused source.
    this.uploadFailed = this.upload.then(
      () => new Promise<never>(() => undefined),
      (error: unknown) => {
        throw error;
      },
    );
    this.uploadFailed.catch(() => undefined);
  }

  /** Adds a file and waits until the ZIP has read it; a failed upload ends the wait. */
  async add(source: Readable, name: string, mtime: Date): Promise<void> {
    this.zip.addReadStream(source, name, { compress: false, mtime });
    try {
      await Promise.race([finished(source), this.uploadFailed]);
    } catch (error) {
      source.destroy();
      if (error instanceof StorageFailure) throw error;
      throw new StorageFailure(error);
    }
  }

  addBuffer(bytes: Buffer, name: string, mtime: Date): void {
    this.zip.addBuffer(bytes, name, { compress: false, mtime });
  }

  /** Ends the ZIP; resolves once storage holds all of it. */
  finish(): Promise<{ size: number }> {
    this.zip.end();
    return this.upload;
  }

  /** Stops the upload and removes whatever this attempt stored. */
  async abort(error: unknown): Promise<void> {
    this.output.destroy(error instanceof Error ? error : new Error(String(error)));
    await this.upload.catch(() => undefined);
    await this.storage.delete(this.key).catch(() => undefined);
  }
}
