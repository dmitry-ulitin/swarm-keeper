import { describe, expect, it } from 'vitest';
import { contentDisposition, jpegName } from './content-disposition.js';

/** The name a browser takes: RFC 6266 prefers `filename*` (RFC 5987) when present. */
function parsed(header: string): { ascii: string; name: string } {
  const ascii = /filename="([^"]*)"/.exec(header)?.[1];
  const star = /filename\*=UTF-8''([^;]*)/.exec(header)?.[1];
  return { ascii: ascii!, name: decodeURIComponent(star!) };
}

describe('contentDisposition', () => {
  it('original disposition keeps a Cyrillic name with quotes', () => {
    const name = 'Отпуск "2023"; №1.jpg';
    const header = contentDisposition(name);
    expect(header.startsWith('attachment; ')).toBe(true);
    const { ascii, name: decoded } = parsed(header);
    expect(decoded).toBe(name);
    expect(ascii).not.toMatch(/["\\]/);
    expect(ascii).toMatch(/^[\x20-\x7e]+$/);
    expect(ascii.endsWith('.jpg')).toBe(true);
  });

  it('escapes the characters RFC 5987 does not allow bare', () => {
    const header = contentDisposition("it's (a) *test* 100%.png");
    expect(parsed(header).name).toBe("it's (a) *test* 100%.png");
    expect(header).toContain("UTF-8''it%27s%20%28a%29%20%2Atest%2A%20100%25.png");
  });

  it('opens inline when asked', () => {
    const header = contentDisposition('Свидетельство.pdf', 'inline');
    expect(header.startsWith('inline; ')).toBe(true);
    expect(parsed(header).name).toBe('Свидетельство.pdf');
  });

  it('keeps a plain ASCII name as it is', () => {
    expect(contentDisposition('IMG_4127.HEIC')).toBe(
      `attachment; filename="IMG_4127.HEIC"; filename*=UTF-8''IMG_4127.HEIC`,
    );
  });
});

describe('jpegName', () => {
  it('replaces the extension with .jpg, or adds one', () => {
    expect(jpegName('IMG.HEIC')).toBe('IMG.jpg');
    expect(jpegName('scan')).toBe('scan.jpg');
    expect(jpegName('a.b.dng')).toBe('a.b.jpg');
  });
});
