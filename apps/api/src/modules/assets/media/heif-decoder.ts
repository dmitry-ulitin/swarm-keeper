import { createRequire } from 'node:module';
import { Injectable } from '@nestjs/common';
import { MAX_PIXELS, MediaError, type RawImage } from './derivatives.js';

export const HEIF_DECODER = Symbol('HEIF_DECODER');

/**
 * Decodes HEIC/HEIF (iPhone photos) to upright RGBA pixels: the primary image, with the file's
 * transforms applied. The prebuilt sharp cannot (HEVC is left out of it); archive step A5 may
 * swap in a native decoder behind this interface.
 */
export interface HeifDecoder {
  decode(bytes: Uint8Array): Promise<RawImage>;
}

const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']);
/** AVIF shares the HEIF container (and may carry mif1), but sharp reads it and libheif-js not. */
const AVIF_BRANDS = new Set(['avif', 'avis']);
/** Enough of the file to read the `ftyp` box with its compatible brands. */
export const SNIFF_BYTES = 64;

/** By MIME type, or by the `ftyp` brands when the client sent a generic type. */
export function isHeif(mime: string, head: Uint8Array): boolean {
  if (mime === 'image/avif') {
    return false;
  }
  if (mime === 'image/heic' || mime === 'image/heif') {
    return true;
  }
  if (head.length < 12) {
    return false;
  }
  const text = (from: number, to: number) =>
    Buffer.from(head.subarray(from, to)).toString('latin1');
  if (text(4, 8) !== 'ftyp') {
    return false;
  }
  const boxEnd = Math.min(head.length, Buffer.from(head).readUInt32BE(0));
  const brands = [text(8, 12)];
  for (let at = 16; at + 4 <= boxEnd; at += 4) {
    brands.push(text(at, at + 4));
  }
  return HEIF_BRANDS.has(brands[0]!) && !brands.some((b) => AVIF_BRANDS.has(b));
}

interface LibheifImage {
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  display(
    target: { data: Uint8ClampedArray; width: number; height: number },
    done: (result: { data: Uint8ClampedArray } | null) => void,
  ): void;
  free(): void;
}
interface Libheif {
  HeifDecoder: new () => { decode(bytes: Uint8Array): LibheifImage[] };
}

/** libheif compiled to WebAssembly (libheif-js): slower than native, but needs no OS packages. */
@Injectable()
export class LibheifWasmDecoder implements HeifDecoder {
  private libheif?: Libheif;

  async decode(bytes: Uint8Array): Promise<RawImage> {
    const images = new (this.load().HeifDecoder)().decode(bytes);
    try {
      const image = images.find((i) => i.is_primary()) ?? images[0];
      if (!image) {
        throw new MediaError('CORRUPT_FILE');
      }
      const width = image.get_width();
      const height = image.get_height();
      if (width * height > MAX_PIXELS) {
        throw new MediaError('UNSUPPORTED_FORMAT');
      }
      const data = new Uint8ClampedArray(width * height * 4);
      const shown = await new Promise<boolean>((resolve) =>
        image.display({ data, width, height }, (result) => resolve(result !== null)),
      );
      if (!shown) {
        throw new MediaError('CORRUPT_FILE');
      }
      return { width, height, data: new Uint8Array(data.buffer) };
    } finally {
      for (const image of images) {
        image.free();
      }
    }
  }

  private load(): Libheif {
    // The wasm bundle carries its binary inline; loaded on first use, then kept.
    this.libheif ??= createRequire(import.meta.url)('libheif-js/wasm-bundle') as Libheif;
    return this.libheif;
  }
}
