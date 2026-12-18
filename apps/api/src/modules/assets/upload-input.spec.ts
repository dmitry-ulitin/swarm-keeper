import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { titleFromName } from './document-title.js';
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
      kind: 'photo',
    });
    expect(parseUploadInput({ ...valid, mime: 'video/mp4' }, MAX).mime).toBe('video/mp4');
  });

  it('tells the kind from the type and the asked kind', () => {
    const kind = (body: object) => parseUploadInput({ ...valid, ...body }, MAX).kind;
    expect(kind({})).toBe('photo');
    expect(kind({ mime: 'video/mp4' })).toBe('video');
    expect(kind({ kind: 'document' })).toBe('document');
    expect(kind({ mime: 'application/pdf' })).toBe('document');
    expect(kind({ mime: 'application/PDF', kind: 'document' })).toBe('document');
  });

  it('refuses a video as a document, and unknown kinds', () => {
    expect(failure({ ...valid, mime: 'video/mp4', kind: 'document' })).toEqual({
      status: 415,
      body: { code: 'UNSUPPORTED_MEDIA_TYPE', params: {} },
    });
    expect(failure({ ...valid, kind: 'album' })).toEqual({
      status: 400,
      body: { code: 'INVALID_REQUEST', params: { field: 'kind' } },
    });
    expect(failure({ ...valid, mime: 'application/pdf', kind: 'photo' })).toEqual({
      status: 415,
      body: { code: 'UNSUPPORTED_MEDIA_TYPE', params: {} },
    });
  });

  it('refuses SVG as unsupported media', () => {
    expect(failure({ ...valid, mime: 'image/svg+xml' })).toEqual({
      status: 415,
      body: { code: 'UNSUPPORTED_MEDIA_TYPE', params: {} },
    });
  });

  it('parses an optional file modification date', () => {
    expect(parseUploadInput(valid, MAX).fileModifiedAt).toBeUndefined();
    expect(
      parseUploadInput({ ...valid, fileModifiedAt: '2024-05-01T10:00:00Z' }, MAX).fileModifiedAt,
    ).toEqual(new Date('2024-05-01T10:00:00Z'));
  });

  it('rejects an unparsable or future file modification date', () => {
    const invalid = {
      status: 400,
      body: { code: 'INVALID_REQUEST', params: { field: 'fileModifiedAt' } },
    };
    expect(failure({ ...valid, fileModifiedAt: 'yesterday' })).toEqual(invalid);
    expect(failure({ ...valid, fileModifiedAt: 1714557600000 })).toEqual(invalid);
    const later = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
    expect(failure({ ...valid, fileModifiedAt: later })).toEqual(invalid);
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

  it('rejects anything but photos, videos and PDFs', () => {
    expect(failure({ ...valid, mime: 'application/zip' })).toEqual({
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

describe('titleFromName', () => {
  it('drops the last extension', () => {
    expect(titleFromName('Паспорт.scan.pdf')).toBe('Паспорт.scan');
    expect(titleFromName('  Letter 1952.JPG ')).toBe('Letter 1952');
    expect(titleFromName('README')).toBe('README');
  });

  it('keeps the whole name when nothing else is left', () => {
    expect(titleFromName('.pdf')).toBe('.pdf');
  });

  it('cuts to 300 characters', () => {
    expect(titleFromName(`${'a'.repeat(400)}.pdf`)).toHaveLength(300);
  });
});
