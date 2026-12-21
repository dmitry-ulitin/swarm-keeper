import type { Worker } from 'tesseract.js';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { fixture } from '../testing.js';
import { TesseractOcr } from './ocr.js';
import { PdfjsRenderer } from './pdf-renderer.js';

// Real tesseract.js with the rus+eng data shipped in node_modules: no network.
describe('TesseractOcr', () => {
  const ocr = new TesseractOcr();
  afterAll(() => ocr.onModuleDestroy());

  it('reads Russian and English from a scan', async () => {
    let text = '';
    for await (const page of new PdfjsRenderer().pages(fixture('ocr-scan.pdf'), 1, 1)) {
      text = (await ocr.recognize(page.image!)).toLowerCase();
    }
    expect(text).toContain('свидетельство');
    expect(text).toContain('рождении');
    expect(text).toContain('birth');
    expect(text).toContain('1956');
  }, 60_000);

  it('reads a phone photo upright', async () => {
    const text = (await ocr.recognize({ path: fixture('ocr-photo.jpg') })).toLowerCase();
    expect(text).toContain('certificate');
    expect(text).toContain('свидетельство');
  }, 60_000);

  it('a page tesseract refuses reads as no text, without taking the process down', async () => {
    const worker = await (ocr as unknown as { ready(): Promise<Worker> }).ready();
    // tesseract.js 7 throws from its message handler when a job fails and no errorHandler is set.
    await expect(worker.recognize(Buffer.from('not an image'))).rejects.toBeDefined();
    const refuse = vi.spyOn(worker, 'recognize').mockRejectedValueOnce(new Error('refused'));
    expect(await ocr.recognize({ path: fixture('ocr-photo.jpg') })).toBe('');
    refuse.mockRestore();
    expect((await ocr.recognize({ path: fixture('ocr-photo.jpg') })).toLowerCase()).toContain(
      'birth',
    );
  }, 60_000);

  it('gives an empty text when a page takes too long, and still works after', async () => {
    const hasty = new TesseractOcr({ timeoutMs: 1 });
    try {
      expect(await hasty.recognize({ path: fixture('ocr-photo.jpg') })).toBe('');
    } finally {
      await hasty.onModuleDestroy();
    }
    expect((await ocr.recognize({ path: fixture('ocr-photo.jpg') })).toLowerCase()).toContain(
      'birth',
    );
  }, 60_000);
});
