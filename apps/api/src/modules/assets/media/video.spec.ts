import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExifTool } from 'exiftool-vendored';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture } from '../testing.js';
import { MediaError } from './derivatives.js';
import { extractPoster, ffmpegPath, renditionSize, transcode720 } from './video.js';

describe('video media', () => {
  const exiftool = new ExifTool({ maxProcs: 1 });
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'video-spec-'));
  });
  afterAll(async () => {
    await exiftool.end();
    await rm(dir, { recursive: true, force: true });
  });

  it('renditionSize keeps small videos and scales the shorter side to 720', () => {
    expect(renditionSize(160, 120)).toEqual({ width: 160, height: 120 });
    expect(renditionSize(3840, 2160)).toEqual({ width: 1280, height: 720 });
    expect(renditionSize(1080, 1920)).toEqual({ width: 720, height: 1280 });
    const odd = renditionSize(1001, 721);
    expect(Math.min(odd.width, odd.height)).toBe(720);
    expect(odd.width % 2).toBe(0);
    expect(odd.height % 2).toBe(0);
    expect(renditionSize(161, 121)).toEqual({ width: 160, height: 120 });
  });

  it('takes a poster from a 1 s clip', async () => {
    const out = join(dir, 'poster.png');
    await extractPoster(fixture('clip.mp4'), out, 1000);
    const meta = await sharp(out).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['png', 160, 120]);
  });

  it('takes a poster when the duration is unknown', async () => {
    const out = join(dir, 'poster-unknown.png');
    await extractPoster(fixture('clip.mp4'), out, null);
    expect((await sharp(out).metadata()).width).toBe(160);
  });

  it('takes the first frame when the video track ends before the stated duration', async () => {
    // A container longer than its video track (audio runs on): the seek lands past the last frame.
    const out = join(dir, 'poster-short-track.png');
    await extractPoster(fixture('clip.mp4'), out, 60_000);
    expect((await sharp(out).metadata()).width).toBe(160);
  });

  it('takes an upright poster from a portrait clip', async () => {
    const out = join(dir, 'poster-portrait.png');
    await extractPoster(fixture('clip-portrait.mp4'), out, 1000);
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([120, 160]);
  });

  it('transcodes to H.264 with faststart', async () => {
    const out = join(dir, 'clip-720.mp4');
    await transcode720(fixture('clip.mp4'), out, { width: 160, height: 120 });
    const tags = await exiftool.read(out);
    expect(tags.CompressorID).toBe('avc1');
    expect([tags.ImageWidth, tags.ImageHeight]).toEqual([160, 120]);
    const head = (await readFile(out)).subarray(0, 64 * 1024).toString('latin1');
    expect(head.indexOf('moov')).toBeGreaterThan(-1);
    expect(head.indexOf('moov')).toBeLessThan(head.indexOf('mdat'));
  });

  it('transcodes a portrait clip upright at the given size', async () => {
    const out = join(dir, 'portrait-720.mp4');
    await transcode720(fixture('clip-portrait.mp4'), out, { width: 120, height: 160 });
    const tags = await exiftool.read(out);
    expect([tags.ImageWidth, tags.ImageHeight]).toEqual([120, 160]);
    expect(tags.Rotation ?? 0).toBe(0);
  });

  it('transcodes a clip without audio', async () => {
    const out = join(dir, 'silent-720.mp4');
    await transcode720(fixture('clip.mp4'), out, { width: 160, height: 120 });
    expect((await exiftool.read(out)).AudioFormat).toBeUndefined();
  });

  it('keeps the audio of a clip that has it, as AAC', async () => {
    const withAudio = join(dir, 'with-audio.mp4');
    // prettier-ignore
    const made = spawnSync(ffmpegPath(), [
      '-v', 'error', '-i', fixture('clip.mp4'), '-f', 'lavfi', '-i', 'sine=duration=1',
      '-c:v', 'copy', '-c:a', 'aac', '-shortest', '-y', withAudio,
    ]);
    expect(made.status).toBe(0);
    const out = join(dir, 'with-audio-720.mp4');
    await transcode720(withAudio, out, { width: 160, height: 120 });
    expect((await exiftool.read(out)).AudioFormat).toBe('mp4a');
  });

  it('rejects an unreadable video as CORRUPT_FILE', async () => {
    const broken = join(dir, 'broken.mp4');
    await writeFile(broken, (await readFile(fixture('clip.mp4'))).subarray(0, 2048));
    await expect(extractPoster(broken, join(dir, 'broken.png'), 1000)).rejects.toEqual(
      new MediaError('CORRUPT_FILE'),
    );
    await expect(
      transcode720(broken, join(dir, 'broken-720.mp4'), { width: 160, height: 120 }),
    ).rejects.toEqual(new MediaError('CORRUPT_FILE'));
  });
});
