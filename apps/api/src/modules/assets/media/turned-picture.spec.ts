import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExifTool } from 'exiftool-vendored';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture } from '../testing.js';
import { MediaError, renderDerivatives } from './derivatives.js';
import { LibheifWasmDecoder } from './heif-decoder.js';
import { readMetadata } from './metadata.js';
import { turnedPicture } from './turned-picture.js';
import { uprightSource } from './upright-source.js';

const exif = new ExifTool({ maxProcs: 1 });
const heif = new LibheifWasmDecoder();
const ID = '01a2cbd2-7bea-770a-b9bb-96c84c9e0900';
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'turned-picture-'));
});
afterAll(async () => {
  await exif.end();
  await rm(dir, { recursive: true, force: true });
});

const work = () => mkdtemp(join(dir, 'w-'));

/** The picture as it is shown before the turn. */
async function shown(path: string, mime: string) {
  const meta = await readMetadata(exif, path, 'photo');
  const source = await uprightSource(exif, heif, path, mime, meta, await work());
  const rendered = await renderDerivatives(source);
  return { ...rendered, preview: rendered.derivatives.find((d) => d.kind === 'preview_1440')! };
}

const SMALL = 32;
const small = (image: sharp.Sharp) =>
  image
    .flatten({ background: '#ffffff' })
    .resize(SMALL, SMALL, { fit: 'fill' })
    .toColourspace('srgb')
    .raw()
    .toBuffer();

/** The mean difference of two pictures of the same proportions, 0 to 255. */
async function difference(a: sharp.Sharp, b: sharp.Sharp): Promise<number> {
  const [one, other] = [await small(a), await small(b)];
  return one.reduce((sum, value, i) => sum + Math.abs(value - other[i]!), 0) / one.length;
}

describe('turnedPicture', () => {
  const files = [
    ['exif-orient6.jpg', 'image/jpeg', 'image/jpeg'],
    ['no-exif.jpg', 'image/jpeg', 'image/jpeg'],
    ['photo.heic', 'image/heic', 'image/jpeg'],
    ['raw-portrait.dng', 'image/x-adobe-dng', 'image/jpeg'],
    ['screenshot.png', 'image/png', 'image/png'],
  ] as const;

  for (const [name, mime, becomes] of files) {
    it.each([90, 180, 270] as const)(`turns ${name} by %i, clockwise`, async (turn) => {
      const path = fixture(name);
      const before = await shown(path, mime);
      const out = await turnedPicture(exif, heif, { path, mime }, turn, ID, await work());

      expect(out.mime).toBe(becomes);
      const [w, h] = turn === 180 ? [before.width, before.height] : [before.height, before.width];
      expect([out.width, out.height]).toEqual([w, h]);
      const meta = await sharp(out.path).metadata();
      expect([meta.width, meta.height]).toEqual([w, h]);
      expect(`image/${meta.format}`).toBe(becomes);

      const upright = await sharp(before.preview.bytes).rotate(turn).png().toBuffer();
      expect(await difference(sharp(out.path), sharp(upright))).toBeLessThan(8);
      // The fixtures are no even fields: turned the other way they would differ.
      const other = await sharp(before.preview.bytes)
        .rotate(turn + 180)
        .png()
        .toBuffer();
      expect(await difference(sharp(out.path), sharp(other))).toBeGreaterThan(8);
    });

    it(`keeps what ${name} says about itself`, async () => {
      const path = fixture(name);
      const out = await turnedPicture(exif, heif, { path, mime }, 90, ID, await work());
      const before = await readMetadata(exif, path, 'photo');
      const after = await readMetadata(exif, out.path, 'photo');
      for (const key of [
        'takenAtLocal',
        'takenAtOffset',
        'cameraMake',
        'cameraModel',
        'lens',
      ] as const) {
        expect(after[key]).toBe(before[key]);
      }
      expect(after.latitude ?? 0).toBeCloseTo(before.latitude ?? 0, 4);
      expect(after.longitude ?? 0).toBeCloseTo(before.longitude ?? 0, 4);
      expect([null, 1]).toContain(after.orientation);
      // One the camera put in would still lie the old way.
      const tags = await exif.read(out.path);
      expect(tags.ThumbnailImage).toBeUndefined();
      expect(tags.InstanceID).toBe(ID);
    });
  }

  it('makes different bytes for every copy', async () => {
    const input = { path: fixture('no-exif.jpg'), mime: 'image/jpeg' };
    const one = await turnedPicture(exif, heif, input, 90, ID, await work());
    const other = await turnedPicture(exif, heif, input, 90, ID.replace(/0$/, '1'), await work());
    expect((await readFile(one.path)).equals(await readFile(other.path))).toBe(false);
  });

  it('refuses a file it cannot decode', async () => {
    const input = { path: fixture('corrupt.jpg'), mime: 'image/jpeg' };
    await expect(turnedPicture(exif, heif, input, 90, ID, await work())).rejects.toThrow(
      MediaError,
    );
  });
});
