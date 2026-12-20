import { afterAll, describe, expect, it } from 'vitest';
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
