import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixture } from '../testing.js';
import { MediaError } from './derivatives.js';
import { PdfjsRenderer } from './pdf-renderer.js';

/** Share of pixels that are not white: a blank page renders ~0. */
function ink(data: Uint8Array): number {
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i]! < 200) dark++;
  }
  return dark / (data.length / 4);
}

describe('PdfjsRenderer', () => {
  const renderer = new PdfjsRenderer();

  it('renders the first page of a text PDF upright, 2048 px on its long side', async () => {
    const { image, pageCount } = await renderer.firstPage(fixture('text.pdf'));
    expect(pageCount).toBe(2);
    expect(image.height).toBe(2048);
    expect(image.width).toBeCloseTo((2048 * 595) / 842, -1);
    expect(image.data.length).toBe(image.width * image.height * 4);
    expect(ink(image.data)).toBeGreaterThan(0.001);
  });

  it('renders a scanned page with its picture', async () => {
    const { image, pageCount } = await renderer.firstPage(fixture('scan.pdf'));
    expect(pageCount).toBe(1);
    expect(image.height).toBe(2048);
    expect(image.width).toBeLessThan(image.height);
    expect(ink(image.data)).toBeGreaterThan(0.01);
  });

  it('fails a password-protected PDF as encrypted', async () => {
    await expect(renderer.firstPage(fixture('encrypted.pdf'))).rejects.toEqual(
      new MediaError('PDF_ENCRYPTED'),
    );
  });

  it('fails a broken PDF as unreadable', async () => {
    await expect(renderer.firstPage(fixture('truncated.pdf'))).rejects.toEqual(
      new MediaError('PDF_UNREADABLE'),
    );
  });

  it('gives up on a render that never ends and stops its thread', async () => {
    const hang = join(tmpdir(), `pdf-hang-${process.pid}.mjs`);
    await writeFile(hang, 'setInterval(() => {}, 1000);\n');
    const slow = new PdfjsRenderer({ timeoutMs: 200, workerUrl: new URL(`file://${hang}`) });
    const started = Date.now();
    await expect(slow.firstPage(fixture('text.pdf'))).rejects.toEqual(
      new MediaError('PDF_TIMEOUT'),
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(slow.running).toBe(0);
  });

  it('refuses a PDF over the size cap without starting a thread', async () => {
    const small = new PdfjsRenderer({ maxBytes: 100 });
    await expect(small.firstPage(fixture('text.pdf'))).rejects.toEqual(
      new MediaError('PDF_TOO_LARGE'),
    );
    expect(small.running).toBe(0);
  });

  it('fails a render that runs out of its memory as too large, and stops its thread', async () => {
    const hog = join(tmpdir(), `pdf-hog-${process.pid}.mjs`);
    await writeFile(hog, 'const keep = []; for (;;) keep.push(new Array(1e6).fill(1));\n');
    const tight = new PdfjsRenderer({ memoryMb: 32, workerUrl: new URL(`file://${hog}`) });
    await expect(tight.firstPage(fixture('text.pdf'))).rejects.toEqual(
      new MediaError('PDF_TOO_LARGE'),
    );
    expect(tight.running).toBe(0);
  });
});
