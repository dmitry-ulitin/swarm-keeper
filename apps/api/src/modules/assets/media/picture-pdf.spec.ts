import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExifTool } from 'exiftool-vendored';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp, { type Sharp } from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture } from '../testing.js';
import { MediaError, renderDerivatives } from './derivatives.js';
import { type HeifDecoder, LibheifWasmDecoder } from './heif-decoder.js';
import { readMetadata } from './metadata.js';
import { PdfjsRenderer } from './pdf-renderer.js';
import { type PdfPicture, pdfPicture, writePdf } from './picture-pdf.js';
import { uprightSource } from './upright-source.js';

const ID = '01a2cbd2-7bea-770a-b9bb-96c84c9e0900';
const exif = new ExifTool({ maxProcs: 1 });
const heif = new LibheifWasmDecoder();
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'picture-pdf-'));
});
afterAll(async () => {
  await exif.end();
  await rm(dir, { recursive: true, force: true });
});

const work = () => mkdtemp(join(dir, 'w-'));
const stored = async (bytes: Uint8Array) => {
  const path = join(await work(), 'picture');
  await writeFile(path, bytes);
  return path;
};
const picture = async (path: string, mime: string, decoder: HeifDecoder = heif) =>
  pdfPicture(exif, decoder, { path, mime }, await work());
async function pdf(pictures: PdfPicture[], id = ID): Promise<Buffer> {
  const all = async function* () {
    yield* pictures;
  };
  const parts: Buffer[] = [];
  for await (const part of writePdf(id, all())) parts.push(part);
  return Buffer.concat(parts);
}
const sizes = async (bytes: Buffer) => {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const doc = await task.promise;
  const views: number[][] = [];
  for (let n = 1; n <= doc.numPages; n++) views.push((await doc.getPage(n)).view);
  await task.destroy();
  return views;
};
/** Each page as it looks, about 300 dots an inch. */
async function rendered(bytes: Buffer): Promise<{ image: Sharp; width: number; height: number }[]> {
  const path = await stored(bytes);
  const out = [];
  for await (const { image } of new PdfjsRenderer().pages(path, 1, 100)) {
    const { width, height, data } = image!;
    out.push({ image: sharp(data, { raw: { width, height, channels: 4 } }), width, height });
  }
  return out;
}

const [A4_SHORT, A4_LONG] = [595.28, 841.89];
const MARGIN = 28.35;
/** Where a picture of these proportions lies on its rendered sheet. */
function place(page: { width: number; height: number }, width: number, height: number) {
  const dots = Math.min(page.width, page.height) / A4_SHORT;
  const [room, tall] = [page.width - 2 * MARGIN * dots, page.height - 2 * MARGIN * dots];
  const scale = Math.min(room / width, tall / height);
  const [w, h] = [width * scale, height * scale];
  return { left: (page.width - w) / 2, top: (page.height - h) / 2, width: w, height: h };
}
const small = (image: Sharp, side = 24) =>
  image
    .flatten({ background: '#ffffff' })
    .resize(side, side, { fit: 'fill' })
    .toColourspace('srgb')
    .raw()
    .toBuffer();
async function difference(a: Sharp, b: Sharp): Promise<number> {
  const [one, other] = [await small(a), await small(b)];
  return one.reduce((sum, value, i) => sum + Math.abs(value - other[i]!), 0) / one.length;
}
const cut = (
  page: { image: Sharp },
  { left, top, width, height }: ReturnType<typeof place>,
): Sharp =>
  page.image.clone().extract({
    ...{ left: Math.ceil(left) + 1, top: Math.ceil(top) + 1 },
    ...{ width: Math.floor(width) - 3, height: Math.floor(height) - 3 },
  });
/** The page is white but for that place. */
async function whiteAround(page: { image: Sharp; width: number }, at: ReturnType<typeof place>) {
  const { data, info } = await page.image.clone().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i]! + data[i + 1]! + data[i + 2]! >= 750) continue;
    const [x, y] = [(i / info.channels) % info.width, Math.floor(i / info.channels / info.width)];
    if (x < at.left - 2 || x > at.left + at.width + 2) return false;
    if (y < at.top - 2 || y > at.top + at.height + 2) return false;
  }
  return true;
}

/** Four corners of four colours, wider than high. */
const CORNERS = ['#e02020', '#20c020', '#2020e0', '#202020'];
const corners = () =>
  sharp({ create: { width: 300, height: 200, channels: 3, background: '#ffffff' } }).composite(
    CORNERS.map((background, n) => ({
      input: { create: { width: 150, height: 100, channels: 3 as const, background } },
      ...{ left: (n % 2) * 150, top: Math.floor(n / 2) * 100 },
    })),
  );

describe('pdfPicture and writePdf', () => {
  it.each([
    ['exif-orient6.jpg', 'image/jpeg', 'DCTDecode'],
    ['no-exif.jpg', 'image/jpeg', 'DCTDecode'],
    ['photo.heic', 'image/heic', 'DCTDecode'],
    ['raw-portrait.dng', 'image/x-adobe-dng', 'DCTDecode'],
    ['screenshot.png', 'image/png', 'FlateDecode'],
  ])('puts %s on a sheet of its own, as it is shown', async (name, mime, filter) => {
    const meta = await readMetadata(exif, fixture(name), 'photo');
    const source = await uprightSource(exif, heif, fixture(name), mime, meta, await work());
    const shown = await renderDerivatives(source);
    const one = await picture(fixture(name), mime);
    expect(one.filter).toBe(filter);
    const bytes = await pdf([one]);
    const wide = shown.width > shown.height;
    const [view] = await sizes(bytes);
    expect(view![2]).toBeCloseTo(wide ? A4_LONG : A4_SHORT, 1);
    expect(view![3]).toBeCloseTo(wide ? A4_SHORT : A4_LONG, 1);

    const [page] = await rendered(bytes);
    const at = place(page!, shown.width, shown.height);
    expect(await whiteAround(page!, at)).toBe(true);
    const preview = shown.derivatives.find((d) => d.kind === 'preview_1440')!;
    expect(await difference(cut(page!, at), sharp(preview.bytes))).toBeLessThan(8);
  });

  it('shows every orientation a camera writes upright', async () => {
    const pictures: PdfPicture[] = [];
    const wanted: Buffer[] = [];
    for (let orientation = 1; orientation <= 8; orientation++) {
      const jpeg = await corners().jpeg({ quality: 100 }).withMetadata({ orientation }).toBuffer();
      const one = await picture(await stored(jpeg), 'image/jpeg');
      expect(one).toMatchObject({ orientation, width: 300, height: 200 });
      pictures.push(one);
      wanted.push(await sharp(jpeg).rotate().png().toBuffer());
    }
    const pages = await rendered(await pdf(pictures));
    expect(pages).toHaveLength(8);
    for (const [n, page] of pages.entries()) {
      const { width, height } = await sharp(wanted[n]).metadata();
      const seen = cut(page, place(page, width, height));
      expect(await difference(seen, sharp(wanted[n])), `orientation ${n + 1}`).toBeLessThan(6);
    }
  });

  it('keeps every pixel of a PNG, what is transparent on white', async () => {
    const png = await sharp(
      Buffer.from(
        Array.from({ length: 40 * 30 * 4 }, (_, i) =>
          i % 4 === 3 ? (i % 3) * 127 : (i * 37) % 256,
        ),
      ),
      { raw: { width: 40, height: 30, channels: 4 } },
    )
      .png()
      .toBuffer();
    const bytes = await pdf([await picture(await stored(png), 'image/png')]);
    const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
    const page = await (await task.promise).getPage(1);
    const { fnArray, argsArray } = await page.getOperatorList();
    const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const [name] = argsArray[fnArray.indexOf(OPS.paintImageXObject)] as [string];
    const image = await new Promise<{ data: Uint8Array; width: number; height: number }>((done) =>
      page.objs.get(name, done),
    );
    const flat = await sharp(png).flatten({ background: '#ffffff' }).raw().toBuffer();
    expect([image.width, image.height]).toEqual([40, 30]);
    const channels = image.data.length / (40 * 30);
    const seen = Buffer.from(
      Array.from(
        { length: 40 * 30 * 3 },
        (_, i) => image.data[Math.floor(i / 3) * channels + (i % 3)]!,
      ),
    );
    expect(seen.equals(flat)).toBe(true);
    await task.destroy();
  });

  it.each(['b-w', 'cmyk'])('shows a picture stored as %s in its colours', async (space) => {
    const jpeg = await sharp({
      create: { width: 200, height: 100, channels: 3, background: '#c08040' },
    })
      .toColourspace(space)
      .jpeg({ quality: 100 })
      .toBuffer();
    const one = await picture(await stored(jpeg), 'image/jpeg');
    expect(one.components).toBe(space === 'cmyk' ? 4 : 1);
    const [page] = await rendered(await pdf([one]));
    const seen = cut(page!, place(page!, 200, 100));
    expect(await difference(seen, sharp(jpeg))).toBeLessThan(space === 'cmyk' ? 25 : 4);
  });

  it('keeps the colours of a phone: a JPEG’s profile and a HEIC’s', async () => {
    const p3 = await corners().jpeg().withIccProfile('p3').toBuffer();
    const path = await stored(p3);
    const jpeg = await picture(path, 'image/jpeg');
    expect(jpeg.icc!.toString('latin1', 36, 40)).toBe('acsp');
    // The decoder gives bare pixels; what they mean is in the file.
    const decode = async () => ({ width: 2, height: 1, data: new Uint8Array(8).fill(255) });
    const heic = await picture(path, 'image/heic', { decode });
    expect(heic).toMatchObject({ width: 2, height: 1, orientation: 1, filter: 'DCTDecode' });
    expect(heic.icc!.equals(jpeg.icc!)).toBe(true);
    expect((await pdf([jpeg])).includes('/ICCBased')).toBe(true);
  });

  it('tells nothing of when, where and with what a picture was taken', async () => {
    const jpeg = await stored(await corners().jpeg().toBuffer());
    await exif.write(
      jpeg,
      {
        ...{ Make: 'SecretCam', DateTimeOriginal: '2026:05:01 10:00:00' },
        ...{ GPSLatitude: 48.85, GPSLongitude: 2.35, 'XMP:Description': 'SecretWords' },
      } as never,
      { writeArgs: ['-overwrite_original'] },
    );
    const bytes = await pdf([
      await picture(jpeg, 'image/jpeg'),
      await picture(fixture('raw-portrait.dng'), 'image/x-adobe-dng'),
      await picture(fixture('photo.heic'), 'image/heic'),
    ]);
    for (const word of ['Exif', 'xpacket', 'ns.adobe.com', 'Secret', '2026', 'GPS']) {
      expect(bytes.includes(word), word).toBe(false);
    }
  });

  it('puts the pages in the order given, each as large as it is wide or high', async () => {
    const wide = await picture(await stored(await corners().jpeg().toBuffer()), 'image/jpeg');
    const high = { ...wide, orientation: 6 };
    const views = await sizes(await pdf([high, wide, high]));
    expect(views.map((v) => v[2]! > v[3]!)).toEqual([false, true, false]);
  });

  it('is never the same file twice', async () => {
    const one = await picture(fixture('no-exif.jpg'), 'image/jpeg');
    const [a, b] = [await pdf([one]), await pdf([one], ID.replace('01a2', '01a3'))];
    expect(a.length).toBe(b.length);
    expect(a.equals(b)).toBe(false);
    expect(a.equals(await pdf([one]))).toBe(true);
  });

  it('holds one picture at a time', async () => {
    const one = await picture(fixture('no-exif.jpg'), 'image/jpeg');
    const log: string[] = [];
    const pictures = async function* () {
      for (let n = 1; n <= 3; n++) {
        log.push(`asked ${n}`);
        yield { ...one, data: Buffer.concat([one.data, Buffer.from(`#${n}`)]) };
      }
    };
    for await (const part of writePdf(ID, pictures())) {
      for (let n = 1; n <= 3; n++) if (part.includes(`#${n}`)) log.push(`written ${n}`);
    }
    expect(log).toEqual([1, 2, 3].flatMap((n) => [`asked ${n}`, `written ${n}`]));
  });

  it('refuses a broken picture', async () => {
    await expect(picture(fixture('corrupt.jpg'), 'image/jpeg')).rejects.toBeInstanceOf(MediaError);
  });
});
