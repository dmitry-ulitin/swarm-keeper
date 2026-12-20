import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { Injectable } from '@nestjs/common';
import { MediaError, type RawImage } from './derivatives.js';

export const PDF_RENDERER = Symbol('PDF_RENDERER');

/**
 * Renders a PDF's first page for its previews: upright RGBA pixels on white, and the page
 * count. Fails with `PDF_ENCRYPTED`, `PDF_UNREADABLE`, `PDF_TIMEOUT` or `PDF_TOO_LARGE`
 * (MediaError).
 */
export interface PdfRenderer {
  firstPage(path: string): Promise<{ image: RawImage; pageCount: number }>;
}

/** Long side of the rendered page: the 1440 px preview is made from it. */
const MAX_SIDE = 2048;
/**
 * An embedded image larger than this is left out of the render: pdf.js would decode it into
 * typed arrays outside the thread's heap, where `MEMORY_MB` does not reach.
 */
const MAX_IMAGE_PIXELS = 50_000_000;
const TIMEOUT_MS = 60_000;
/** pdf.js reads the whole file into the thread: larger PDFs get no preview. */
const MAX_BYTES = 512 * 1024 * 1024;
/** The thread's JS heap; decoded images are bounded by `MAX_IMAGE_PIXELS` instead. */
const MEMORY_MB = 1024;

type Answer =
  | { ok: true; width: number; height: number; data: Uint8Array; pageCount: number }
  | { ok: false; code: 'PDF_ENCRYPTED' | 'PDF_UNREADABLE'; message: string };

/**
 * pdf.js (`pdfjs-dist`) with the prebuilt `@napi-rs/canvas`: no OS packages. Each render runs
 * in its own worker thread, terminated when it takes longer than the timeout.
 */
@Injectable()
export class PdfjsRenderer implements PdfRenderer {
  private readonly timeoutMs: number;
  private readonly workerUrl: URL;
  private readonly maxBytes: number;
  private readonly memoryMb: number;
  private threads = 0;

  constructor(
    options: { timeoutMs?: number; workerUrl?: URL; maxBytes?: number; memoryMb?: number } = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.maxBytes = options.maxBytes ?? MAX_BYTES;
    this.memoryMb = options.memoryMb ?? MEMORY_MB;
    // `.ts` under Vitest, `.js` in the build: the worker sits next to this module.
    const ext = extname(fileURLToPath(import.meta.url));
    this.workerUrl = options.workerUrl ?? new URL(`./pdf-render.worker${ext}`, import.meta.url);
  }

  /** Worker threads alive right now. */
  get running(): number {
    return this.threads;
  }

  async firstPage(path: string): Promise<{ image: RawImage; pageCount: number }> {
    if ((await stat(path)).size > this.maxBytes) throw new MediaError('PDF_TOO_LARGE');
    return this.render(path);
  }

  private render(path: string): Promise<{ image: RawImage; pageCount: number }> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(this.workerUrl, {
        workerData: { path, maxSide: MAX_SIDE, maxImagePixels: MAX_IMAGE_PIXELS },
        resourceLimits: {
          maxOldGenerationSizeMb: this.memoryMb,
          maxYoungGenerationSizeMb: Math.min(64, this.memoryMb),
        },
      });
      this.threads++;
      let settled = false;
      // Answers once the thread has stopped, so a hung render never outlives its job.
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker.terminate().finally(() => {
          this.threads--;
          fn();
        });
      };
      const timer = setTimeout(
        () => finish(() => reject(new MediaError('PDF_TIMEOUT'))),
        this.timeoutMs,
      );
      worker.once('exit', () =>
        finish(() => reject(new Error('PDF render thread exited without an answer'))),
      );
      worker.once('error', (error: Error & { code?: string }) =>
        finish(() =>
          reject(
            error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new MediaError('PDF_TOO_LARGE') : error,
          ),
        ),
      );
      worker.once('message', (answer: Answer) =>
        finish(() =>
          answer.ok
            ? resolve({
                image: { width: answer.width, height: answer.height, data: answer.data },
                pageCount: answer.pageCount,
              })
            : reject(new MediaError(answer.code)),
        ),
      );
    });
  }
}
