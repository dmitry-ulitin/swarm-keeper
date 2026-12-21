import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExifTool } from 'exiftool-vendored';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture } from '../testing.js';
import { LibheifWasmDecoder } from './heif-decoder.js';
import { printJpeg } from './print-jpeg.js';

const exif = new ExifTool({ maxProcs: 1 });
const heif = new LibheifWasmDecoder();
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'print-jpeg-'));
});
afterAll(async () => {
  await exif.end();
  await rm(dir, { recursive: true, force: true });
});

/** A fresh working directory per case, as the build gives each file. */
const work = async (name: string) => mkdtemp(join(dir, `${name}-`));

describe('printJpeg', () => {
  it('turns HEIC into an upright JPEG that keeps DateTimeOriginal and GPS', async () => {
    const src = join(await work('heic'), 'photo.heic');
    await copyFile(fixture('photo.heic'), src);
    await exif.write(src, { GPSLatitude: 55.75, GPSLatitudeRef: 'N' }, ['-overwrite_original']);
    const before = await exif.read(src);

    const out = await printJpeg(
      exif,
      heif,
      { path: src, mime: 'image/heic' },
      await work('heic-out'),
    );

    expect(out.converted).toBe(true);
    const meta = await sharp(out.path).metadata();
    expect(meta.format).toBe('jpeg');
    expect([meta.width, meta.height]).toEqual([800, 600]);
    const after = await exif.read(out.path);
    expect(String(after.DateTimeOriginal)).toBe(String(before.DateTimeOriginal));
    expect(after.GPSLatitude).toBeCloseTo(55.75, 4);
    expect([undefined, 1]).toContain(after.Orientation);
  });

  it('gives a RAW its embedded JPEG, upright', async () => {
    const out = await printJpeg(
      exif,
      heif,
      { path: fixture('raw-portrait.dng'), mime: 'image/x-adobe-dng' },
      await work('raw'),
    );
    expect(out.converted).toBe(true);
    const meta = await sharp(out.path).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.height!).toBeGreaterThan(meta.width!);
    expect([undefined, 1]).toContain((await exif.read(out.path)).Orientation);
  });

  it('converts other image formats, such as WebP', async () => {
    const webp = join(await work('webp'), 'a.webp');
    await sharp(fixture('no-exif.jpg')).webp().toFile(webp);
    const out = await printJpeg(exif, heif, { path: webp, mime: 'image/webp' }, await work('w'));
    expect(out.converted).toBe(true);
    expect((await sharp(out.path).metadata()).format).toBe('jpeg');
  });

  it('leaves JPEG, PNG and video alone', async () => {
    for (const [name, mime] of [
      ['no-exif.jpg', 'image/jpeg'],
      ['screenshot.png', 'image/png'],
      ['clip.mp4', 'video/mp4'],
      ['text.pdf', 'application/pdf'],
    ] as const) {
      const path = fixture(name);
      expect(await printJpeg(exif, heif, { path, mime }, await work('same'))).toEqual({
        path,
        converted: false,
      });
    }
  });

  it('throws on a file it cannot decode', async () => {
    await expect(
      printJpeg(
        exif,
        heif,
        { path: fixture('corrupt.jpg'), mime: 'image/heic' },
        await work('bad'),
      ),
    ).rejects.toThrow();
  });
});
