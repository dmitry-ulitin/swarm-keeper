// Runs in a worker thread (pdf-renderer.ts), so a PDF that hangs pdf.js can be terminated.
// Loaded by Node directly in tests (type stripping) and as compiled .js in dist: it imports
// packages only, never sibling modules.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';

interface Job {
  path: string;
  maxSide: number;
  /** Larger embedded images are skipped, not decoded. */
  maxImagePixels: number;
}

const require = createRequire(import.meta.url);
const base = require.resolve('pdfjs-dist/package.json').replace(/package\.json$/, '');

async function render({ path, maxSide, maxImagePixels }: Job) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { createCanvas } = await import('@napi-rs/canvas');
  const task = pdfjs.getDocument({
    data: new Uint8Array(await readFile(path)),
    standardFontDataUrl: `${base}standard_fonts/`,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    disableFontFace: true,
    maxImageSize: maxImagePixels,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const unit = page.getViewport({ scale: 1 });
    // At most maxSide² pixels, whatever size the page box claims.
    const viewport = page.getViewport({ scale: maxSide / Math.max(unit.width, unit.height) });
    const width = Math.max(1, Math.round(viewport.width));
    const height = Math.max(1, Math.round(viewport.height));
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    // Pages are paper: transparent areas show white, never black.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    await page.render({ canvas, canvasContext: context, viewport } as never).promise;
    // A copy: the canvas's own buffer cannot be transferred to the main thread.
    const data = new Uint8Array(context.getImageData(0, 0, width, height).data);
    return { width, height, data, pageCount: doc.numPages };
  } finally {
    await task.destroy();
  }
}

render(workerData as Job).then(
  (result) => parentPort!.postMessage({ ok: true, ...result }, [result.data.buffer]),
  (error: unknown) => {
    const name = (error as { name?: string } | null)?.name;
    parentPort!.postMessage({
      ok: false,
      code: name === 'PasswordException' ? 'PDF_ENCRYPTED' : 'PDF_UNREADABLE',
      message: String((error as Error)?.message ?? error),
    });
  },
);
