import { describe, expect, it } from 'vitest';
import { mimeFor } from './mime';

describe('mimeFor', () => {
  it.each([
    [{ name: 'a.jpg', type: 'image/jpeg' }, 'image/jpeg'],
    [{ name: 'A.PNG', type: 'IMAGE/PNG' }, 'image/png'],
    [{ name: 'IMG_1.HEIC', type: '' }, 'image/heic'],
    [{ name: 'b.heif', type: 'application/octet-stream' }, 'image/heif'],
    [{ name: 'c.dng', type: '' }, 'image/x-adobe-dng'],
    [{ name: 'd.CR3', type: '' }, 'image/x-cr3'],
    [{ name: 'd.cr2', type: '' }, 'image/x-cr2'],
    [{ name: 'e.nef', type: '' }, 'image/x-nef'],
    [{ name: 'e.arw', type: '' }, 'image/x-arw'],
    [{ name: 'e.raf', type: '' }, 'image/x-raf'],
    [{ name: 'e.orf', type: '' }, 'image/x-orf'],
    [{ name: 'e.rw2', type: '' }, 'image/x-rw2'],
    [{ name: 'f.mts', type: '' }, 'video/mp2t'],
    [{ name: 'g.m2ts', type: '' }, 'video/mp2t'],
    [{ name: 'h.mkv', type: '' }, 'video/x-matroska'],
    [{ name: 'i.3gp', type: '' }, 'video/3gpp'],
    [{ name: 'notes.txt', type: 'text/plain' }, null],
    [{ name: 'noext', type: '' }, null],
    [{ name: '.heic', type: '' }, 'image/heic'],
  ])('mimeFor(%o) → %s', (file, expected) => {
    expect(mimeFor(file)).toBe(expected);
  });

  it.each([
    ...['jpg', 'jpeg', 'jfif', 'png', 'gif', 'webp', 'avif', 'bmp', 'tif', 'tiff'].map(
      (ext) => [ext, 'image/'] as const,
    ),
    ...['mp4', 'm4v', 'mov', 'avi', 'webm', 'mpg', 'mpeg', 'wmv'].map(
      (ext) => [ext, 'video/'] as const,
    ),
  ])('knows common types by extension when the type is empty: %s', (ext, group) => {
    expect(mimeFor({ name: `a.${ext}`, type: '' })).toContain(group);
  });

  it('knows no type for an SVG or a text file', () => {
    expect(mimeFor({ name: 'a.svg', type: '' })).toBeNull();
    expect(mimeFor({ name: 'a.txt', type: '' })).toBeNull();
  });
});

describe('mimeFor documents', () => {
  it('takes PDFs and images, never videos', () => {
    expect(mimeFor({ name: 'a.pdf', type: 'application/pdf' }, 'document')).toBe('application/pdf');
    expect(mimeFor({ name: 'scan.PDF', type: '' }, 'document')).toBe('application/pdf');
    expect(mimeFor({ name: 'a.jpg', type: 'image/jpeg' }, 'document')).toBe('image/jpeg');
    expect(mimeFor({ name: 'a.heic', type: '' }, 'document')).toBe('image/heic');
    expect(mimeFor({ name: 'a.mp4', type: 'video/mp4' }, 'document')).toBeNull();
  });

  it('takes PDFs among photos too (they go up as documents)', () => {
    expect(mimeFor({ name: 'a.pdf', type: 'application/pdf' })).toBe('application/pdf');
    expect(mimeFor({ name: 'scan.PDF', type: '' })).toBe('application/pdf');
    expect(mimeFor({ name: 'a.docx', type: '' })).toBeNull();
  });
});
