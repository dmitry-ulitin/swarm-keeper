import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture } from '../testing.js';
import {
  type Derivative,
  type DerivativeKind,
  MediaError,
  renderDerivatives,
} from './derivatives.js';

const byKind = (all: Derivative[]) =>
  Object.fromEntries(all.map((d) => [d.kind, d])) as Record<DerivativeKind, Derivative>;
const rendered = async (input: Parameters<typeof renderDerivatives>[0]) =>
  (await renderDerivatives(input)).derivatives;
const isWebp = (bytes: Uint8Array) =>
  Buffer.from(bytes.subarray(0, 4)).toString('latin1') === 'RIFF' &&
  Buffer.from(bytes.subarray(8, 12)).toString('latin1') === 'WEBP';

describe('renderDerivatives', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'deriv-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('rotates by EXIF orientation', async () => {
    const out = await renderDerivatives({ path: fixture('exif-orient6.jpg') });
    expect([out.width, out.height]).toEqual([480, 640]);
    const all = byKind(out.derivatives);
    expect(all.thumb_256).toMatchObject({ width: 192, height: 256 });
    expect(all.thumb_512).toMatchObject({ width: 384, height: 512 });
    expect(all.preview_1440).toMatchObject({ width: 480, height: 640 });
    const meta = await sharp(all.thumb_256.bytes).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([192, 256, 'webp']);
  });

  it('caps a panorama thumbnail at four times its height', async () => {
    const path = join(dir, 'pano.png');
    await sharp({
      create: { width: 4000, height: 500, channels: 3, background: { r: 10, g: 90, b: 160 } },
    })
      .png()
      .toFile(path);
    const all = byKind(await rendered({ path }));
    expect(all.thumb_256).toMatchObject({ width: 1024, height: 256 });
    expect(all.thumb_512).toMatchObject({ width: 2000, height: 500 });
    expect(all.preview_1440).toMatchObject({ width: 1440, height: 180 });
  });

  it('never upscales a small image', async () => {
    const path = join(dir, 'small.png');
    await sharp({ create: { width: 100, height: 100, channels: 4, background: '#fff8' } })
      .png()
      .toFile(path);
    const all = (await renderDerivatives({ path })).derivatives;
    expect(all.map((d) => [d.kind, d.width, d.height])).toEqual([
      ['thumb_256', 100, 100],
      ['thumb_512', 100, 100],
      ['preview_1440', 100, 100],
    ]);
    expect(all.every((d) => isWebp(d.bytes))).toBe(true);
  });

  it('renders from raw RGBA pixels', async () => {
    const width = 800;
    const height = 600;
    const data = new Uint8Array(width * height * 4).fill(200);
    const all = byKind(await rendered({ raw: { width, height, data } }));
    expect(all.thumb_256).toMatchObject({ width: 341, height: 256 });
    expect(all.preview_1440).toMatchObject({ width: 800, height: 600 });
  });

  it('keeps no metadata in a derivative', async () => {
    const all = byKind(await rendered({ path: fixture('exif-orient6.jpg') }));
    const meta = await sharp(all.preview_1440.bytes).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });

  it('fails a truncated file as corrupt', async () => {
    await expect(renderDerivatives({ path: fixture('corrupt.jpg') })).rejects.toEqual(
      new MediaError('CORRUPT_FILE'),
    );
  });

  it('fails a file of no image format as unsupported', async () => {
    const path = join(dir, 'text.jpg');
    await writeFile(path, 'this is not an image at all');
    await expect(renderDerivatives({ path })).rejects.toEqual(new MediaError('UNSUPPORTED_FORMAT'));
  });

  it('fails an image over 100 megapixels as unsupported', async () => {
    const huge = { raw: { width: 20_000, height: 5_001, data: new Uint8Array(4) } };
    await expect(renderDerivatives(huge)).rejects.toEqual(new MediaError('UNSUPPORTED_FORMAT'));
  });
});
