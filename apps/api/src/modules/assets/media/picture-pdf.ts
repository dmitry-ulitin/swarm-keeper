import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import type { ExifTool, PreviewTag } from 'exiftool-vendored';
import sharp from 'sharp';
import { MAX_PIXELS, MediaError, decode } from './derivatives.js';
import type { HeifDecoder } from './heif-decoder.js';
import { jpegParts, profileFor } from './jpeg-parts.js';
import { readMetadata } from './metadata.js';
import { uprightSource } from './upright-source.js';

/** A picture as a PDF holds it. */
export interface PdfPicture {
  data: Buffer;
  /** How `data` is compressed: a JPEG as it is, or a PNG's rows. */
  filter: 'DCTDecode' | 'FlateDecode';
  /** Of the stored pixels, before the orientation. */
  width: number;
  height: number;
  components: 1 | 3 | 4;
  icc: Buffer | null;
  /** Its CMYK values are stored upside down. */
  inverted: boolean;
  /** EXIF's, 1 to 8: the sheet turns the picture, its bytes stay. */
  orientation: number;
}

/** As the corrected copies have (`turnedPicture`). */
const QUALITY = 95;

/**
 * A picture for a PDF at full quality: a JPEG byte for byte, a PNG without loss, anything else (of
 * a camera RAW, the JPEG it embeds) as a new JPEG. Nothing of its EXIF, GPS and XMP goes along,
 * only its colour profile. A broken picture fails with a MediaError. `dir` takes working files.
 */
export async function pdfPicture(
  exif: ExifTool,
  heif: HeifDecoder,
  input: { path: string; mime: string },
  dir: string,
): Promise<PdfPicture> {
  const meta = await readMetadata(exif, input.path, 'photo');
  const source = await uprightSource(exif, heif, input.path, input.mime, meta, dir);
  if ('raw' in source) {
    // Bare pixels: the file says what its colours mean, as phones store more than sRGB has.
    const icc = await profileOf(exif, input.path);
    return { ...(await encoded(source)), icc: icc && profileFor(icc, 3) ? icc : null };
  }
  if (meta.fileType === 'PNG') return pngPicture(source.path);
  const parts = meta.fileType === 'JPEG' ? jpegParts(await readFile(source.path)) : null;
  if (!parts) return encoded(source);
  const { data, width, height, components, icc, adobe, orientation } = parts;
  return {
    ...{ data, filter: 'DCTDecode', width, height, components, icc, orientation },
    inverted: components === 4 && adobe,
  };
}

async function profileOf(exif: ExifTool, path: string): Promise<Buffer | null> {
  try {
    // Its types name previews alone; it reads any binary tag.
    return await exif.extractBinaryTagToBuffer('ICC_Profile' as PreviewTag, path);
  } catch {
    return null;
  }
}

/** Upright and as a JPEG. */
async function encoded(source: Parameters<typeof decode>[0]): Promise<PdfPicture> {
  const { data, info } = await decode(source);
  const { width, height, channels } = info;
  const jpeg = await sharp(data, { raw: { width, height, channels } })
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .jpeg({ quality: QUALITY, chromaSubsampling: '4:4:4' })
    .toBuffer();
  return {
    ...{ data: jpegParts(jpeg)!.data, filter: 'DCTDecode', width, height, components: 3 },
    ...{ icc: null, inverted: false, orientation: 1 },
  };
}

/** A PNG's pixels: PDF readers take its compressed rows as they are, written anew without alpha. */
async function pngPicture(path: string): Promise<PdfPicture> {
  let made: { data: Buffer; info: { width: number; height: number } };
  try {
    made = await sharp(path, { limitInputPixels: MAX_PIXELS })
      .rotate()
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .png({ palette: false, progressive: false })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new MediaError('CORRUPT_FILE');
  }
  const rows: Buffer[] = [];
  let colours = 0;
  for (let at = 8; at < made.data.length;) {
    const length = made.data.readUInt32BE(at);
    const type = made.data.toString('latin1', at + 4, at + 8);
    const body = made.data.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') colours = body[9]!;
    if (type === 'IDAT') rows.push(body);
    at += length + 12;
  }
  return {
    ...{ data: Buffer.concat(rows), filter: 'FlateDecode' },
    ...{ width: made.info.width, height: made.info.height },
    // PNG's colour type: 0 is grey, 2 is RGB.
    ...{ components: colours === 0 ? 1 : 3, icc: null, inverted: false, orientation: 1 },
  };
}

/** A4 in points, and 10 mm around the picture: any printer prints it whole. */
const SHORT = 595.28;
const LONG = 841.89;
const MARGIN = 28.35;

const SPACES = { 1: 'DeviceGray', 3: 'DeviceRGB', 4: 'DeviceCMYK' };

const CATALOG = 1;
const PAGES = 2;

/**
 * A PDF with a sheet for each picture, upright or on its side as the picture is, the picture whole
 * in the middle. Written as it goes: the next picture is asked for once the one before is out.
 * `id` (a UUID) is in the file, so two documents never have the same bytes. It says nothing about
 * who made it, when and with what.
 */
export async function* writePdf(
  id: string,
  pictures: AsyncIterable<PdfPicture>,
): AsyncGenerator<Buffer> {
  /** Where each object starts, by its number. */
  const starts: number[] = [];
  let length = 0;
  let next = PAGES + 1;
  const out = (bytes: Buffer) => {
    length += bytes.length;
    return bytes;
  };
  const object = (number: number, dictionary: string, stream?: Buffer) => {
    starts[number] = length;
    const head = `${number} 0 obj\n`;
    if (!stream) return out(Buffer.from(`${head}<< ${dictionary} >>\nendobj\n`, 'latin1'));
    return out(
      Buffer.concat([
        Buffer.from(`${head}<< ${dictionary} /Length ${stream.length} >>\nstream\n`, 'latin1'),
        stream,
        Buffer.from('\nendstream\nendobj\n', 'latin1'),
      ]),
    );
  };

  // Four bytes above 127 say that the file is not text.
  yield out(Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1'));
  const sheets: number[] = [];
  for await (const picture of pictures) {
    let space = `/${SPACES[picture.components]}`;
    if (picture.icc) {
      const profile = next++;
      yield object(
        profile,
        `/N ${picture.components} /Alternate ${space} /Filter /FlateDecode`,
        deflateSync(picture.icc),
      );
      space = `[/ICCBased ${profile} 0 R]`;
    }
    const [image, content, sheet] = [next++, next++, next++];
    const { width, height, filter, components } = picture;
    yield object(
      image,
      `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${space}` +
        ` /BitsPerComponent 8 /Filter /${filter}` +
        (filter === 'FlateDecode'
          ? ` /DecodeParms << /Predictor 15 /Colors ${components} /Columns ${width} >>`
          : '') +
        (picture.inverted ? ' /Decode [1 0 1 0 1 0 1 0]' : ''),
      picture.data,
    );
    const { box, matrix } = layout(picture);
    yield object(content, '', Buffer.from(`q ${matrix.map(points).join(' ')} cm /P Do Q`));
    yield object(
      sheet,
      `/Type /Page /Parent ${PAGES} 0 R /MediaBox [0 0 ${box.join(' ')}]` +
        ` /Resources << /XObject << /P ${image} 0 R >> >> /Contents ${content} 0 R`,
    );
    sheets.push(sheet);
  }
  const kids = sheets.map((sheet) => `${sheet} 0 R`).join(' ');
  yield object(PAGES, `/Type /Pages /Kids [${kids}] /Count ${sheets.length}`);
  yield object(CATALOG, `/Type /Catalog /Pages ${PAGES} 0 R`);

  const table = starts.slice(1).map((start) => `${String(start).padStart(10, '0')} 00000 n \n`);
  const hex = id.replaceAll('-', '').toUpperCase();
  yield Buffer.from(
    `xref\n0 ${next}\n0000000000 65535 f \n${table.join('')}` +
      `trailer\n<< /Size ${next} /Root ${CATALOG} 0 R /ID [<${hex}> <${hex}>] >>\n` +
      `startxref\n${length}\n%%EOF\n`,
    'latin1',
  );
}

const points = (value: number) => String(Number(value.toFixed(3)));

/**
 * The sheet, and the matrix that puts the picture on it the way its orientation says. A PDF draws a
 * picture into the square from 0, 0 (its lower left) to 1, 1.
 */
function layout({ width, height, orientation }: PdfPicture): { box: number[]; matrix: number[] } {
  const [w, h] = orientation >= 5 ? [height, width] : [width, height];
  const box = w > h ? [LONG, SHORT] : [SHORT, LONG];
  const scale = Math.min((box[0]! - 2 * MARGIN) / w, (box[1]! - 2 * MARGIN) / h);
  const [W, H] = [w * scale, h * scale];
  const [x, y] = [(box[0]! - W) / 2, (box[1]! - H) / 2];
  const [right, top] = [x + W, y + H];
  const matrices = [
    [W, 0, 0, H, x, y],
    [-W, 0, 0, H, right, y],
    [-W, 0, 0, -H, right, top],
    [W, 0, 0, -H, x, top],
    [0, -H, -W, 0, right, top],
    [0, -H, W, 0, x, top],
    [0, H, W, 0, x, y],
    [0, H, -W, 0, right, y],
  ];
  return { box, matrix: matrices[orientation - 1]! };
}
