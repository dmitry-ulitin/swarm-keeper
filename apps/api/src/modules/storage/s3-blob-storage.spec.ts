import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import { S3BlobStorage } from './s3-blob-storage.js';
import { storageEnv } from './storage-env.js';

// Runs against the dev Garage (pnpm infra:up); each run uses its own key prefix.
const storage = new S3BlobStorage(storageEnv());
const prefix = `test/${randomUUID()}`;
const MiB = 1024 * 1024;

async function put(url: string, body: Uint8Array, contentType?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (contentType) headers['content-type'] = contentType;
  return fetch(url, { method: 'PUT', body, headers });
}

describe('S3BlobStorage', () => {
  it('accepts a PUT to a presigned URL', async () => {
    const key = `${prefix}/single`;
    const body = new TextEncoder().encode('hello');
    const url = await storage.presignPut(key, {
      contentLength: body.length,
      contentType: 'image/jpeg',
      expiresIn: 60,
    });
    const res = await put(url, body, 'image/jpeg');
    expect(res.status).toBe(200);
    expect(await storage.head(key)).toEqual({ size: 5 });
    await storage.delete(key);
  });

  it('completes a multipart upload and streams the whole object', async () => {
    const key = `${prefix}/multi`;
    const first = new Uint8Array(5 * MiB).fill(1);
    const second = new Uint8Array([2]);
    const uploadId = await storage.createMultipart(key, 'video/mp4');
    const parts = [];
    for (const [i, bytes] of [first, second].entries()) {
      const res = await put(await storage.presignPart(key, uploadId, i + 1, 60), bytes);
      expect(res.status).toBe(200);
      parts.push({ partNumber: i + 1, etag: res.headers.get('etag') ?? '' });
    }
    await storage.completeMultipart(key, uploadId, parts);
    const all = await buffer(await storage.read(key));
    expect(all.length).toBe(5 * MiB + 1);
    expect(all[0]).toBe(1);
    expect(all[5 * MiB]).toBe(2);
    await storage.delete(key);
  });

  it('aborts a multipart upload, leaving no object', async () => {
    const key = `${prefix}/aborted`;
    const uploadId = await storage.createMultipart(key, 'video/mp4');
    await put(await storage.presignPart(key, uploadId, 1, 60), new Uint8Array([1]));
    await storage.abortMultipart(key, uploadId);
    expect(await storage.head(key)).toBeNull();
  });

  it('putStream writes a stream and reports its size', async () => {
    const key = `${prefix}/stream-small`;
    const bytes = randomBytes(3 * MiB);
    expect(await storage.putStream(key, Readable.from([bytes]), 'video/mp4')).toEqual({
      size: bytes.length,
    });
    expect(await storage.head(key)).toEqual({ size: bytes.length });
    expect((await buffer(await storage.read(key))).equals(bytes)).toBe(true);
  });

  it('putStream uploads a body larger than one part', async () => {
    const key = `${prefix}/stream-large`;
    const bytes = randomBytes(12 * MiB);
    // Several chunks, as a file stream delivers them.
    const chunks = Array.from({ length: 12 }, (_, i) => bytes.subarray(i * MiB, (i + 1) * MiB));
    expect(await storage.putStream(key, Readable.from(chunks), 'video/mp4')).toEqual({
      size: bytes.length,
    });
    expect((await buffer(await storage.read(key))).equals(bytes)).toBe(true);
  });

  it('answers null for a missing key and deletes without error twice', async () => {
    const key = `${prefix}/missing`;
    expect(await storage.head(key)).toBeNull();
    await storage.delete(key);
    await storage.delete(key);
  });

  it('puts an object and serves it through a presigned GET with response headers', async () => {
    const key = `${prefix}/derivative.webp`;
    const body = new TextEncoder().encode('webp bytes');
    await storage.put(key, body, 'image/webp');
    expect(await storage.head(key)).toEqual({ size: body.length });
    const url = await storage.presignGet(key, {
      expiresIn: 60,
      contentType: 'image/webp',
      cacheControl: 'private, max-age=31536000, immutable',
    });
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(body);
    await storage.delete(key);
  });
});
