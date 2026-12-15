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
});
