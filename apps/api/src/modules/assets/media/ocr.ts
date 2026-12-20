import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import sharp from 'sharp';
import { OEM, type Worker, createWorker } from 'tesseract.js';
import type { RawImage } from './derivatives.js';
import { OCR_MAX_SIDE } from './pdf-renderer.js';

export const OCR_ENGINE = Symbol('OCR_ENGINE');

/** Reads the text of one page: a rendered page, or an image file (turned upright by its EXIF). */
export interface OcrEngine {
  /** The text, or `''` when the page took too long. */
  recognize(image: RawImage | { path: string }): Promise<string>;
}

const LANGUAGES = ['rus', 'eng'] as const;
const OCR_TIMEOUT_MS = 120_000;

const require = createRequire(import.meta.url);

/**
 * A folder holding the LSTM models ("best_int") of the `@tesseract.js-data/*` packages, linked
 * from node_modules: never fetched. tesseract.js reads every language from one `langPath`, and
 * its `{ code, data }` form is broken in 7.0.0 (it passes the bytes where the code belongs).
 */
async function languageFolder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'swarm-keeper-tessdata-'));
  for (const code of LANGUAGES) {
    const pkg = dirname(require.resolve(`@tesseract.js-data/${code}`));
    const file = `${code}.traineddata.gz`;
    await symlink(join(pkg, '4.0.0_best_int', file), join(dir, file));
  }
  return dir;
}

/**
 * tesseract.js (WebAssembly in its own worker thread) with Russian and English: no OS packages.
 * One tesseract worker, made on first use and kept; a page that takes longer than the timeout,
 * or that tesseract refuses, terminates it (the next page makes a new one) and reads as no text.
 */
@Injectable()
export class TesseractOcr implements OcrEngine, OnModuleDestroy {
  private readonly logger = new Logger('TesseractOcr');
  private readonly timeoutMs: number;
  private worker: Promise<Worker> | null = null;
  private folder: Promise<string> | null = null;

  constructor(options: { timeoutMs?: number } = {}) {
    this.timeoutMs = options.timeoutMs ?? OCR_TIMEOUT_MS;
  }

  async recognize(image: RawImage | { path: string }): Promise<string> {
    const png = await normalise(image);
    const worker = await this.ready();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.timeoutMs);
    });
    try {
      const result = await Promise.race([worker.recognize(png), timeout]);
      if (result === null) {
        this.logger.warn(`A page took longer than ${this.timeoutMs} ms: read as no text`);
        await this.stop();
        return '';
      }
      return result.data.text;
    } catch (error) {
      // Tesseract refused the page: it reads as no text, and the next page gets a fresh worker.
      this.logger.warn(`Tesseract refused a page: read as no text: ${String(error)}`);
      await this.stop();
      return '';
    } finally {
      clearTimeout(timer);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
    const folder = this.folder;
    this.folder = null;
    if (folder) await rm(await folder, { recursive: true, force: true });
  }

  private ready(): Promise<Worker> {
    this.folder ??= languageFolder();
    if (!this.worker) {
      const created = (async () =>
        createWorker(LANGUAGES.join('+'), OEM.LSTM_ONLY, {
          langPath: await this.folder!,
          gzip: true,
          cacheMethod: 'none',
          // Without it tesseract.js throws a failed job from its message handler: an uncaught
          // exception that would take the whole worker process down. The job's own promise
          // rejects all the same.
          errorHandler: () => {},
        }))();
      // A worker that could not start is not kept: the next page tries again.
      this.worker = created.catch((error: unknown) => {
        this.worker = null;
        throw error;
      });
    }
    return this.worker;
  }

  private async stop(): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    if (worker) await (await worker.catch(() => null))?.terminate();
  }
}

/** Grayscale PNG, upright, at most `OCR_MAX_SIDE` on its long side. */
function normalise(image: RawImage | { path: string }): Promise<Buffer> {
  const input =
    'path' in image
      ? sharp(image.path).rotate()
      : sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } });
  return input
    .grayscale()
    .resize({ width: OCR_MAX_SIDE, height: OCR_MAX_SIDE, fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer();
}
