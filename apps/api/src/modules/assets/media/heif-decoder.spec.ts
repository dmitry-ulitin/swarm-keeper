import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { fixture } from '../testing.js';
import { MediaError } from './derivatives.js';
import { LibheifWasmDecoder, isHeif } from './heif-decoder.js';

describe('LibheifWasmDecoder', () => {
  const decoder = new LibheifWasmDecoder();

  it('decodes an iPhone-style HEIC to RGBA pixels', async () => {
    const image = await decoder.decode(await readFile(fixture('photo.heic')));
    expect([image.width, image.height]).toEqual([800, 600]);
    expect(image.data.length).toBe(800 * 600 * 4);
  });

  it('fails bytes that are not HEIF as corrupt', async () => {
    await expect(decoder.decode(await readFile(fixture('no-exif.jpg')))).rejects.toEqual(
      new MediaError('CORRUPT_FILE'),
    );
  });
});

describe('isHeif', () => {
  it('recognizes HEIF by MIME type or by the ftyp brand', async () => {
    const heic = await readFile(fixture('photo.heic'));
    const jpeg = await readFile(fixture('no-exif.jpg'));
    expect(isHeif('image/heic', jpeg)).toBe(true);
    expect(isHeif('image/heif', jpeg)).toBe(true);
    expect(isHeif('application/octet-stream', heic)).toBe(true);
    expect(isHeif('image/jpeg', jpeg)).toBe(false);
    expect(isHeif('image/jpeg', new Uint8Array(3))).toBe(false);
    // AVIF may carry the generic mif1 brand: sharp reads it, libheif-js cannot.
    const avif = new Uint8Array(Buffer.from('\0\0\0\x1cftypmif1\0\0\0\0avif', 'latin1'));
    expect(isHeif('image/avif', avif)).toBe(false);
    expect(isHeif('application/octet-stream', avif)).toBe(false);
  });
});
