import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExifTool } from 'exiftool-vendored';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture } from '../testing.js';
import { extractEmbeddedJpeg, readMetadata } from './metadata.js';

describe('readMetadata', () => {
  const exiftool = new ExifTool({ maxProcs: 1 });
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'meta-'));
  });
  afterAll(async () => {
    await exiftool.end();
    await rm(dir, { recursive: true, force: true });
  });

  it('reads capture time with its stated offset, portrait dimensions, camera and GPS', async () => {
    const meta = await readMetadata(exiftool, fixture('exif-orient6.jpg'), 'photo');
    expect(meta).toMatchObject({
      takenAtLocal: '2023-07-14T18:05:09',
      takenAtOffset: 180,
      width: 480,
      height: 640,
      orientation: 6,
      cameraMake: 'Apple',
      cameraModel: 'iPhone 15',
      durationMs: null,
    });
    expect(meta.latitude).toBeCloseTo(55.75, 4);
    expect(meta.longitude).toBeCloseTo(37.62, 4);
    expect(meta.altitude).toBeCloseTo(150, 1);
    expect(meta.raw).toMatchObject({ Make: 'Apple', Model: 'iPhone 15' });
  });

  it('leaves the offset unknown when the file states none, even with no zone at all', async () => {
    const meta = await readMetadata(exiftool, fixture('no-offset.jpg'), 'photo');
    expect(meta).toMatchObject({ takenAtLocal: '2020-01-02T03:04:05', takenAtOffset: null });
  });

  it('has no capture time for a file without metadata', async () => {
    const meta = await readMetadata(exiftool, fixture('no-exif.jpg'), 'photo');
    expect(meta).toMatchObject({
      takenAtLocal: null,
      takenAtOffset: null,
      width: 300,
      height: 200,
      orientation: null,
      latitude: null,
    });
  });

  it('reads a HEIC capture time', async () => {
    const meta = await readMetadata(exiftool, fixture('photo.heic'), 'photo');
    expect(meta).toMatchObject({
      takenAtLocal: '2024-08-01T12:00:00',
      takenAtOffset: 120,
      width: 800,
      height: 600,
    });
  });

  it('treats a QuickTime creation date without a zone as UTC and reads the duration', async () => {
    const meta = await readMetadata(exiftool, fixture('clip.mp4'), 'video');
    expect(meta).toMatchObject({
      takenAtLocal: '2022-01-02T03:04:05',
      takenAtOffset: 0,
      width: 160,
      height: 120,
    });
    expect(meta.durationMs).toBeGreaterThanOrEqual(900);
    expect(meta.durationMs).toBeLessThanOrEqual(1100);
  });

  it('gives a video held upright its displayed, portrait dimensions', async () => {
    const meta = await readMetadata(exiftool, fixture('clip-portrait.mp4'), 'video');
    expect(meta).toMatchObject({ width: 120, height: 160 });
  });

  it('names the file type from the bytes', async () => {
    expect((await readMetadata(exiftool, fixture('raw.dng'), 'photo')).fileType).toBe('DNG');
    expect((await readMetadata(exiftool, fixture('photo.heic'), 'photo')).fileType).toBe('HEIC');
  });

  it('extracts the JPEG a RAW file embeds, and reports when there is none', async () => {
    const out = join(dir, 'preview.jpg');
    expect(await extractEmbeddedJpeg(exiftool, fixture('raw.dng'), out)).toBe(true);
    const bytes = await readFile(out);
    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
    expect(await extractEmbeddedJpeg(exiftool, fixture('no-exif.jpg'), join(dir, 'none.jpg'))).toBe(
      false,
    );
  });
});
