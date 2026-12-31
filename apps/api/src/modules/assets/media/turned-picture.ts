import { join } from 'node:path';
import type { ExifTool } from 'exiftool-vendored';
import sharp from 'sharp';
import type { PictureEdits } from '../picture-edits.js';
import { decode } from './derivatives.js';
import type { HeifDecoder } from './heif-decoder.js';
import { readMetadata } from './metadata.js';
import { copyTags } from './print-jpeg.js';
import { uprightSource } from './upright-source.js';

const QUALITY = 95;

export interface TurnedPicture {
  path: string;
  mime: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
}

/**
 * The uploaded picture turned, at full size, as a file of its own in `dir` (A8c): a PNG stays one,
 * anything else becomes a JPEG (of a camera RAW, the JPEG it embeds). It keeps the EXIF, GPS and
 * XMP of the original, but for what a turn makes untrue. `instanceId` goes into its XMP: no two
 * copies have the same bytes, so a copy belongs to one asset and is never anybody's duplicate.
 */
export async function turnedPicture(
  exif: ExifTool,
  heif: HeifDecoder,
  input: { path: string; mime: string },
  turn: PictureEdits['turn'],
  instanceId: string,
  dir: string,
): Promise<TurnedPicture> {
  const meta = await readMetadata(exif, input.path, 'photo');
  // Decoded first, which turns it upright: sharp would take the turn instead of the EXIF one.
  const { data, info } = await decode(
    await uprightSource(exif, heif, input.path, input.mime, meta, dir),
  );
  const { width, height, channels } = info;
  const image = sharp(data, { raw: { width, height, channels } }).rotate(turn);
  const png = meta.fileType === 'PNG';
  const path = join(dir, png ? 'turned.png' : 'turned.jpg');
  const made = await (
    png
      ? image.png()
      : image
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: QUALITY, chromaSubsampling: '4:4:4' })
  ).toFile(path);
  await copyTags(exif, input.path, path, [
    '-ThumbnailImage=',
    '-ExifImageWidth=',
    '-ExifImageHeight=',
    `-XMP-xmpMM:InstanceID=${instanceId}`,
  ]);
  return {
    path,
    mime: png ? 'image/png' : 'image/jpeg',
    width: made.width,
    height: made.height,
  };
}
