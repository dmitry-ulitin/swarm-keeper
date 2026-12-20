import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { fixture } from '../testing.js';
import { MediaError } from './derivatives.js';
import { PdfPageError, PdfjsRenderer } from './pdf-renderer.js';

/** Share of pixels that are not white: a blank page renders ~0. */
function ink(data: Uint8Array): number {
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i]! < 200) dark++;
  }
  return dark / (data.length / 4);
}

/**
 * A one-page PDF whose image claims `side`×`side` RGB pixels but holds almost no data: a few
 * hundred bytes that pdf.js would decode into gigabytes.
 */
function hugeImagePdf(side: number): Buffer {
  const pixels = deflateSync(Buffer.alloc(192));
  const content = 'q 595 0 0 842 0 0 cm /Im Do Q';
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ' +
        '/Resources << /XObject << /Im 5 0 R >> >> /Contents 4 0 R >>',
    ),
    Buffer.from(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`),
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceRGB ` +
          `/BitsPerComponent 8 /Filter /FlateDecode /Length ${pixels.length} >>\nstream\n`,
      ),
      pixels,
      Buffer.from('\nendstream'),
    ]),
  ];
  const parts = [Buffer.from('%PDF-1.4\n')];
  let length = parts[0]!.length;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(length);
    const part = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    parts.push(part);
    length += part.length;
  });
  const xref = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref}` +
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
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

  it('skips an image too large to decode instead of filling memory outside the heap', async () => {
    const path = join(tmpdir(), `pdf-huge-image-${process.pid}.pdf`);
    await writeFile(path, hugeImagePdf(20_000));
    const before = process.memoryUsage().rss;
    let peak = before;
    const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 10);
    try {
      const { image, pageCount } = await renderer.firstPage(path);
      expect(pageCount).toBe(1);
      expect(image.height).toBe(2048);
    } finally {
      clearInterval(sample);
    }
    // Unbounded, pdf.js decodes 20000² RGBA pixels: over 3 GiB.
    expect(peak - before).toBeLessThan(512 * 1024 * 1024);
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

  describe('pages', () => {
    const all = async <T>(it: AsyncIterable<T>) => {
      const out: T[] = [];
      for await (const x of it) out.push(x);
      return out;
    };

    it('reads the text layer page by page and renders no image for it', async () => {
      const pages = await all(renderer.pages(fixture('text.pdf'), 1, 2));
      expect(pages.map((p) => [p.page, p.pageCount, p.image])).toEqual([
        [1, 2, null],
        [2, 2, null],
      ]);
      expect(pages[0]!.text).toContain('Swarm Keeper test');
      expect(pages[1]!.text).toContain('Page 2');
    });

    it('renders a page with no text layer for OCR', async () => {
      const [page] = await all(renderer.pages(fixture('ocr-scan.pdf'), 1, 1));
      expect(page!.text.trim()).toBe('');
      const image = page!.image!;
      expect(Math.max(image.width, image.height)).toBeLessThanOrEqual(3500);
      expect(Math.max(image.width, image.height)).toBeGreaterThanOrEqual(3000);
      expect(image.data.length).toBe(image.width * image.height * 4);
      expect(ink(image.data)).toBeGreaterThan(0.001);
    });

    it('stops at the asked page', async () => {
      const pages = await all(renderer.pages(fixture('text.pdf'), 2, 2));
      expect(pages.map((p) => p.page)).toEqual([2]);
    });

    it('fails an encrypted PDF', async () => {
      await expect(all(renderer.pages(fixture('encrypted.pdf'), 1, 1))).rejects.toEqual(
        new MediaError('PDF_ENCRYPTED'),
      );
      expect(renderer.running).toBe(0);
    });

    it('names the page whose render never ends, and stops its thread', async () => {
      const hang = join(tmpdir(), `pdf-hang-pages-${process.pid}.mjs`);
      await writeFile(hang, 'setInterval(() => {}, 1000);\n');
      const slow = new PdfjsRenderer({ timeoutMs: 200, workerUrl: new URL(`file://${hang}`) });
      await expect(all(slow.pages(fixture('text.pdf'), 2, 2))).rejects.toEqual(
        new PdfPageError('PDF_TIMEOUT', 2),
      );
      expect(slow.running).toBe(0);
    });

    it('stops its thread when the reader leaves early', async () => {
      for await (const page of renderer.pages(fixture('long.pdf'), 1, 101)) {
        expect(page.page).toBe(1);
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
      expect(renderer.running).toBe(0);
    });
  });
});
