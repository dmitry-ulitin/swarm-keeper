import { join } from 'node:path';
import type { ExifTool } from 'exiftool-vendored';
import sharp from 'sharp';
import { MAX_PIXELS } from './derivatives.js';
import type { HeifDecoder } from './heif-decoder.js';
import { readMetadata } from './metadata.js';
import { uprightSource } from './upright-source.js';

/** Formats print shops and clouds take as they are. */
const KEPT = new Set(['image/jpeg', 'image/png']);
const QUALITY = 92;

/**
 * A photo as a JPEG for a print shop or another cloud (A10a): HEIC/HEIF decoded, a camera RAW's
 * embedded JPEG, any other image format but JPEG and PNG re-encoded; always upright, at full
 * size. The original's EXIF, GPS and XMP are copied onto it, the orientation set to normal.
 * JPEG, PNG, videos and anything else come back as they are (`converted: false`). `dir` takes
 * the working files; a file that cannot be converted throws, and the caller keeps the original.
 */
export async function printJpeg(
  exif: ExifTool,
  heif: HeifDecoder,
  input: { path: string; mime: string },
  dir: string,
): Promise<{ path: string; converted: boolean }> {
  if (!input.mime.startsWith('image/') || KEPT.has(input.mime)) {
    return { path: input.path, converted: false };
  }
  const meta = await readMetadata(exif, input.path, 'photo');
  const source = await uprightSource(exif, heif, input.path, input.mime, meta, dir);
  const image =
    'raw' in source
      ? sharp(source.raw.data, {
          raw: { width: source.raw.width, height: source.raw.height, channels: 4 },
        })
      : sharp(source.path, { limitInputPixels: MAX_PIXELS, pages: 1 }).rotate();
  const out = join(dir, 'print.jpg');
  await image.flatten({ background: '#ffffff' }).jpeg({ quality: QUALITY }).toFile(out);
  await copyTags(exif, input.path, out);
  return { path: out, converted: true };
}

/**
 * Copies the EXIF, GPS and XMP of `from` onto a file whose pixels are upright already: the copied
 * tags must not turn them again. `more` are exiftool's arguments, applied after the copying.
 */
export async function copyTags(
  exif: ExifTool,
  from: string,
  to: string,
  more: readonly string[] = [],
): Promise<void> {
  await exif.write(
    to,
    {},
    {
      writeArgs: [
        '-TagsFromFile',
        from,
        '-all:all',
        '-Orientation#=1',
        ...more,
        '-overwrite_original',
      ],
    },
  );
}
