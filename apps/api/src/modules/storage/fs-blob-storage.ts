import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { BlobStorage } from './blob-storage.js';

/**
 * Local-filesystem storage for unit tests: writing, reading, checking and deleting objects. It
 * cannot issue presigned URLs, so anything a client uploads is tested against S3 (Garage).
 */
export class FsBlobStorage implements BlobStorage {
  constructor(private readonly root: string) {}

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }

  async putStream(key: string, body: Readable): Promise<{ size: number }> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await pipeline(body, createWriteStream(path));
    return { size: (await stat(path)).size };
  }

  presignPut(): Promise<string> {
    return notSupported();
  }
  presignGet(): Promise<string> {
    return notSupported();
  }
  createMultipart(): Promise<string> {
    return notSupported();
  }
  presignPart(): Promise<string> {
    return notSupported();
  }
  completeMultipart(): Promise<void> {
    return notSupported();
  }
  abortMultipart(): Promise<void> {
    return notSupported();
  }

  async head(key: string): Promise<{ size: number } | null> {
    try {
      return { size: (await stat(this.path(key))).size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  async read(key: string): Promise<Readable> {
    await stat(this.path(key));
    return createReadStream(this.path(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  private path(key: string): string {
    if (key.split('/').some((part) => part === '..' || part === '')) {
      throw new Error(`Invalid storage key: ${key}`);
    }
    return join(this.root, key);
  }
}

function notSupported(): Promise<never> {
  return Promise.reject(new Error('not supported by FsBlobStorage'));
}
