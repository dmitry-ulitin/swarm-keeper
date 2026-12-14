import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { parseUploadInput } from './upload-input.js';

const MAX = 1000;
const sha = 'a'.repeat(64);
const valid = { size: 10, mime: 'image/jpeg', sha256: sha, originalName: 'IMG_0001.JPG' };

function failure(body: unknown): { status: number; body: unknown } {
  try {
    parseUploadInput(body, MAX);
  } catch (error) {
    if (error instanceof HttpException) {
      return { status: error.getStatus(), body: error.getResponse() };
    }
    throw error;
  }
  throw new Error('expected a failure');
}

describe('parseUploadInput', () => {
  it('accepts a photo or a video and lowercases the hash', () => {
    expect(parseUploadInput({ ...valid, sha256: 'A'.repeat(64) }, MAX)).toEqual({
      ...valid,
      sha256: sha,
    });
    expect(parseUploadInput({ ...valid, mime: 'video/mp4' }, MAX).mime).toBe('video/mp4');
  });

  it('rejects a malformed hash', () => {
    expect(failure({ ...valid, sha256: 'a'.repeat(63) })).toEqual({
      status: 400,
      body: { code: 'INVALID_REQUEST', params: { field: 'sha256' } },
    });
    expect(failure({ ...valid, sha256: 'g'.repeat(64) }).body).toMatchObject({
      params: { field: 'sha256' },
    });
  });

  it('rejects an empty or non-integer size', () => {
    expect(failure({ ...valid, size: 0 }).body).toEqual({
      code: 'INVALID_REQUEST',
      params: { field: 'size' },
    });
    expect(failure({ ...valid, size: 1.5 }).body).toMatchObject({ params: { field: 'size' } });
    expect(failure({ ...valid, size: '10' }).body).toMatchObject({ params: { field: 'size' } });
  });

  it('rejects anything but photos and videos', () => {
    expect(failure({ ...valid, mime: 'application/pdf' })).toEqual({
      status: 415,
      body: { code: 'UNSUPPORTED_MEDIA_TYPE', params: {} },
    });
    expect(failure({ ...valid, mime: 'image' }).status).toBe(415);
  });

  it('rejects a file over the limit', () => {
    expect(failure({ ...valid, size: MAX + 1 })).toEqual({
      status: 413,
      body: { code: 'FILE_TOO_LARGE', params: { max: MAX } },
    });
  });

  it('rejects a bad original name', () => {
    for (const originalName of ['', 'a/b.jpg', 'a\u0000.jpg', 'x'.repeat(256), 5]) {
      expect(failure({ ...valid, originalName }).body).toMatchObject({
        params: { field: 'originalName' },
      });
    }
  });

  it('rejects a body that is not an object', () => {
    expect(failure(null).body).toMatchObject({ code: 'INVALID_REQUEST' });
  });
});
