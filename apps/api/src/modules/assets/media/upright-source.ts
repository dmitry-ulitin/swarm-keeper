import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ExifTool } from 'exiftool-vendored';
import { MediaError, type RawImage } from './derivatives.js';
import { type HeifDecoder, SNIFF_BYTES, isHeif } from './heif-decoder.js';
import { type MediaMeta, extractEmbeddedJpeg } from './metadata.js';

/** exiftool's FileType for camera RAW: previews come from the JPEG the file embeds. */
const RAW_TYPES = new Set([
  'DNG',
  'CR2',
  'CR3',
  'NEF',
  'NRW',
  'ARW',
  'SR2',
  'RAF',
  'ORF',
  'RW2',
  'PEF',
]);

/**
 * What an image file is drawn from, the way it is shown: HEIC/HEIF decoded (libheif applies the
 * container's transforms), a camera RAW's embedded JPEG tagged with the RAW's orientation, else
 * the file itself (sharp turns it upright by its EXIF). `dir` takes the extracted JPEG.
 * A RAW with no embedded JPEG fails with `UNSUPPORTED_FORMAT`.
 */
export async function uprightSource(
  exif: ExifTool,
  heif: HeifDecoder,
  path: string,
  mime: string,
  meta: MediaMeta,
  dir: string,
): Promise<{ path: string } | { raw: RawImage }> {
  if (isHeif(mime, await head(path))) {
    return { raw: await heif.decode(await readFile(path)) };
  }
  if (isRaw(meta)) {
    const jpeg = join(dir, 'embedded.jpg');
    if (!(await extractEmbeddedJpeg(exif, path, jpeg))) {
      throw new MediaError('UNSUPPORTED_FORMAT');
    }
    await orientLike(exif, jpeg, meta.orientation);
    return { path: jpeg };
  }
  return { path };
}

export function isRaw(meta: MediaMeta): boolean {
  return meta.fileType !== null && RAW_TYPES.has(meta.fileType);
}

/**
 * Cameras tag the RAW with how it was held and usually leave its embedded JPEG untagged:
 * the RAW's orientation goes onto the JPEG unless the JPEG states its own.
 */
async function orientLike(exif: ExifTool, jpeg: string, orientation: number | null): Promise<void> {
  if (orientation === null || orientation === 1) {
    return;
  }
  const own = (await exif.read(jpeg)).Orientation;
  if (typeof own === 'number' && own !== 1) {
    return;
  }
  await exif.write(jpeg, { Orientation: orientation } as never, {
    writeArgs: ['-overwrite_original', '-n'],
  });
}

/** The first bytes of a file, for format sniffing. */
async function head(path: string): Promise<Uint8Array> {
  const file = await open(path, 'r');
  try {
    const buffer = new Uint8Array(SNIFF_BYTES);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}
