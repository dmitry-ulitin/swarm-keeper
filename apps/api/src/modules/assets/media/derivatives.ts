import sharp, { type Sharp } from 'sharp';

/** A file the worker can never turn into previews: settled as failed, never retried. */
export class MediaError extends Error {
  constructor(
    readonly code:
      | 'UNSUPPORTED_FORMAT'
      | 'CORRUPT_FILE'
      | 'PDF_ENCRYPTED'
      | 'PDF_UNREADABLE'
      | 'PDF_TIMEOUT'
      | 'PDF_TOO_LARGE',
  ) {
    super(code);
    this.name = 'MediaError';
  }
}

export type DerivativeKind = 'thumb_256' | 'thumb_512' | 'preview_1440';

export interface Derivative {
  kind: DerivativeKind;
  width: number;
  height: number;
  bytes: Uint8Array;
}

/** Decoded RGBA pixels, already upright. */
export interface RawImage {
  width: number;
  height: number;
  data: Uint8Array;
}

/** The derivatives and the source's size as displayed (upright). */
export interface Rendered {
  width: number;
  height: number;
  derivatives: Derivative[];
}

/** A 48 MP iPhone frame is about 190 MB of RGBA; bigger ones would exhaust memory. */
export const MAX_PIXELS = 100_000_000;
/** A panorama's thumbnail is at most this many times as wide as it is high (centre crop). */
const MAX_THUMB_ASPECT = 4;
const PREVIEW_SIDE = 1440;
const WEBP_QUALITY = 80;

/**
 * The timeline's thumbnails by height (rows are laid out by height) and the viewer's preview by
 * longest side, as WebP without metadata. Never upscales. The source is decoded once, upright
 * by its EXIF orientation, and only its first page or frame is used.
 */
export async function renderDerivatives(
  input: { path: string } | { raw: RawImage },
): Promise<Rendered> {
  const source = await decode(input);
  const { width, height } = source.info;
  const fromSource = () =>
    sharp(source.data, { raw: { width, height, channels: source.info.channels } });

  const thumb = async (kind: DerivativeKind, target: number): Promise<Derivative> => {
    const h = Math.min(target, height);
    const w = Math.min(Math.max(1, Math.round((width * h) / height)), h * MAX_THUMB_ASPECT);
    return encode(kind, fromSource().resize({ width: w, height: h, fit: 'cover' }));
  };
  const derivatives = [
    await thumb('thumb_256', 256),
    await thumb('thumb_512', 512),
    await encode(
      'preview_1440',
      fromSource().resize({
        width: PREVIEW_SIDE,
        height: PREVIEW_SIDE,
        fit: 'inside',
        withoutEnlargement: true,
      }),
    ),
  ];
  return { width, height, derivatives };
}

/** The pixels of a picture, upright by its EXIF orientation. */
export async function decode(input: { path: string } | { raw: RawImage }) {
  let image: Sharp;
  if ('raw' in input) {
    const { width, height, data } = input.raw;
    if (width * height > MAX_PIXELS) {
      throw new MediaError('UNSUPPORTED_FORMAT');
    }
    image = sharp(data, { raw: { width, height, channels: 4 } });
  } else {
    image = sharp(input.path, { limitInputPixels: MAX_PIXELS, pages: 1 }).rotate();
  }
  try {
    return await image.raw().toBuffer({ resolveWithObject: true });
  } catch (error) {
    throw mediaError(error);
  }
}

async function encode(kind: DerivativeKind, image: Sharp): Promise<Derivative> {
  const { data, info } = await image
    .webp({ quality: WEBP_QUALITY })
    .toBuffer({ resolveWithObject: true });
  return { kind, width: info.width, height: info.height, bytes: new Uint8Array(data) };
}

function mediaError(error: unknown): MediaError {
  const message = (error as Error)?.message ?? '';
  return new MediaError(
    /unsupported image format|exceeds pixel limit/i.test(message)
      ? 'UNSUPPORTED_FORMAT'
      : 'CORRUPT_FILE',
  );
}
