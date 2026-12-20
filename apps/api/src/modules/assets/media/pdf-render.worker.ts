// Runs in a worker thread (pdf-renderer.ts), so a PDF that hangs pdf.js can be terminated.
// Loaded by Node directly in tests (type stripping) and as compiled .js in dist: it imports
// packages only, never sibling modules.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';

interface Common {
  path: string;
  /** Larger embedded images are skipped, not decoded. */
  maxImagePixels: number;
}

/** The first page, for previews. */
interface FirstPage extends Common {
  mode: 'first';
  maxSide: number;
}

/**
 * Pages `from`..`to` for their text, one per `next` message from the main thread (so it never
 * holds more than one rendered page): the text layer, and the page rendered for OCR when the
 * layer has fewer than `minLayerChars` non-space characters.
 */
interface Pages extends Common {
  mode: 'pages';
  from: number;
  to: number;
  ocrMaxSide: number;
  ocrDpi: number;
  minLayerChars: number;
}

type Job = FirstPage | Pages;

const require = createRequire(import.meta.url);
const base = require.resolve('pdfjs-dist/package.json').replace(/package\.json$/, '');

type PdfPage = Awaited<ReturnType<Awaited<ReturnType<typeof open>>['getPage']>>;

async function open(job: Job) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(await readFile(job.path)),
    standardFontDataUrl: `${base}standard_fonts/`,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    disableFontFace: true,
    maxImageSize: job.maxImagePixels,
    verbosity: 0,
  });
  const doc = await task.promise;
  return Object.assign(doc, { close: () => task.destroy() });
}

/** The page drawn on white at `scale`, as RGBA. */
async function draw(page: PdfPage, scale: number) {
  const { createCanvas } = await import('@napi-rs/canvas');
  const viewport = page.getViewport({ scale });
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
  return { width, height, data };
}

async function firstPage(job: FirstPage) {
  const doc = await open(job);
  try {
    const page = await doc.getPage(1);
    const unit = page.getViewport({ scale: 1 });
    // At most maxSide² pixels, whatever size the page box claims.
    const image = await draw(page, job.maxSide / Math.max(unit.width, unit.height));
    parentPort!.postMessage({ ok: true, ...image, pageCount: doc.numPages }, [image.data.buffer]);
  } finally {
    await doc.close();
  }
}

/** The main thread's next word: `true` for another page, `false` to stop. */
function next(): Promise<boolean> {
  return new Promise((resolve) =>
    parentPort!.once('message', (m: { next: boolean }) => resolve(m.next)),
  );
}

async function pages(job: Pages) {
  const doc = await open(job);
  try {
    const last = Math.min(job.to, doc.numPages);
    for (let n = job.from; n <= last; n++) {
      if (!(await next())) return;
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join('');
      let image: Awaited<ReturnType<typeof draw>> | null = null;
      if (text.replace(/\s/g, '').length < job.minLayerChars) {
        const unit = page.getViewport({ scale: 1 });
        // About `ocrDpi` (a PDF unit is 1/72 inch), never more than ocrMaxSide on the long side.
        const scale = Math.min(job.ocrDpi / 72, job.ocrMaxSide / Math.max(unit.width, unit.height));
        image = await draw(page, scale);
      }
      page.cleanup();
      parentPort!.postMessage(
        { ok: true, page: n, pageCount: doc.numPages, text, image },
        image ? [image.data.buffer] : [],
      );
    }
    await next();
    parentPort!.postMessage({ ok: true, done: true });
  } finally {
    await doc.close();
  }
}

const job = workerData as Job;
(job.mode === 'pages' ? pages(job) : firstPage(job)).catch((error: unknown) => {
  const name = (error as { name?: string } | null)?.name;
  parentPort!.postMessage({
    ok: false,
    code: name === 'PasswordException' ? 'PDF_ENCRYPTED' : 'PDF_UNREADABLE',
    message: String((error as Error)?.message ?? error),
  });
});
