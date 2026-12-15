import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { text } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BlobStorage } from './blob-storage.js';
import { FsBlobStorage } from './fs-blob-storage.js';
import { blobKey } from './keys.js';

describe('FsBlobStorage', () => {
  let root: string;
  let storage: FsBlobStorage;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'blobs-'));
    storage = new FsBlobStorage(root);
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  it('puts, heads, reads and deletes an object', async () => {
    const key = 'families/f/blobs/b/original';
    await (storage as BlobStorage).put(key, new TextEncoder().encode('hello'), 'text/plain');
    expect(await storage.head(key)).toEqual({ size: 5 });
    expect(await text(await storage.read(key))).toBe('hello');
    await storage.delete(key);
    expect(await storage.head(key)).toBeNull();
    await storage.delete(key);
  });

  it('putStream writes a stream and reports its size', async () => {
    const key = 'families/f/blobs/b/video_720.mp4';
    const bytes = randomBytes(3 * 1024 * 1024);
    expect(
      await (storage as BlobStorage).putStream(key, Readable.from([bytes]), 'video/mp4'),
    ).toEqual({
      size: bytes.length,
    });
    expect(await storage.head(key)).toEqual({ size: bytes.length });
    expect((await buffer(await storage.read(key))).equals(bytes)).toBe(true);
  });

  it('refuses to presign', async () => {
    await expect(
      (storage as BlobStorage).presignPut('k', {
        contentLength: 1,
        contentType: 'image/jpeg',
        expiresIn: 60,
      }),
    ).rejects.toThrow(/not supported/);
  });
});

describe('blobKey', () => {
  it('builds the original key from the family and blob ids', () => {
    expect(blobKey('fam', 'blob')).toBe('families/fam/blobs/blob/original');
  });
});
