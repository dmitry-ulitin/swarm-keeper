import { describe, expect, it } from 'vitest';
import { EntryNames, cleanName, entryTime, exportFileName } from './zip-entries.js';

describe('cleanName', () => {
  it('turns separators into underscores and drops leading dots and control characters', () => {
    expect(cleanName('../a/b\\c.jpg')).toBe('a_b_c.jpg');
    expect(cleanName('.hidden')).toBe('hidden');
    expect(cleanName('a\u0000b\u001fc.png')).toBe('abc.png');
    expect(cleanName('  Лето 2024.heic ')).toBe('Лето 2024.heic');
  });

  it('keeps a name from reading as a drive, which no ZIP takes', () => {
    expect(cleanName('B: day at the lake.jpg')).toBe('B_ day at the lake.jpg');
    expect(cleanName('../c:x.jpg')).toBe('c_x.jpg');
    expect(cleanName('Lake: day 2.jpg')).toBe('Lake: day 2.jpg');
  });

  it('gives a name that cleans to nothing a placeholder', () => {
    expect(cleanName('')).toBe('file');
    expect(cleanName('...')).toBe('file');
    expect(cleanName('/')).toBe('file');
    expect(cleanName('_DSC0001.ARW')).toBe('_DSC0001.ARW');
  });
});

describe('long names', () => {
  const size = (name: string) => Buffer.byteLength(name);

  it('are cut so that a number and .json still fit in the 255 bytes a file system allows', () => {
    const name = cleanName(`${'Й'.repeat(250)}.jpg`);
    expect(name).toMatch(/^Й+\.jpg$/);
    expect(size(`${name.replace('.jpg', ' (4999).jpg')}.json`)).toBeLessThanOrEqual(255);
    expect(size(name)).toBeGreaterThan(200);
  });

  it('are never cut inside a character', () => {
    const name = cleanName(`a${'👨‍👩‍👧'.repeat(30)}.heic`);
    expect(name).toMatch(/^a(👨‍👩‍👧)+\.heic$/u);
  });

  it('may have no real extension', () => {
    expect(size(cleanName('Й'.repeat(250)))).toBeLessThanOrEqual(240);
    expect(size(cleanName(`a.${'Й'.repeat(250)}`))).toBeLessThanOrEqual(240);
  });

  it('leave the others alone', () => {
    const name = `${'x'.repeat(200)}.jpg`;
    expect(cleanName(name)).toBe(name);
  });

  it("hold for the ZIP's own name", () => {
    const zip = exportFileName({ kind: 'album', title: 'Й'.repeat(200), createdAt: new Date() });
    expect(size(zip)).toBeLessThanOrEqual(240);
    expect(zip).toMatch(/Й\.zip$/);
  });
});

describe('exportFileName', () => {
  it('names an album after its title', () => {
    expect(exportFileName({ kind: 'album', title: 'Лето/2024', createdAt: new Date() })).toBe(
      'Лето_2024.zip',
    );
    expect(exportFileName({ kind: 'album', title: '..', createdAt: new Date() })).toBe('album.zip');
  });

  it('names a selection after the UTC day it was asked for', () => {
    expect(
      exportFileName({
        kind: 'selection',
        title: null,
        createdAt: new Date('2026-12-21T23:30:00Z'),
      }),
    ).toBe('photos-2026-12-21.zip');
  });
});

describe('EntryNames', () => {
  it('numbers equal names, in any case, before the extension', () => {
    const names = new EntryNames();
    expect(names.take('IMG.HEIC')).toBe('IMG.HEIC');
    expect(names.take('img.heic')).toBe('img (2).heic');
    expect(names.take('IMG.HEIC')).toBe('IMG (3).HEIC');
    expect(names.take('IMG (2).heic')).toBe('IMG (2) (2).heic');
    expect(names.take('README')).toBe('README');
    expect(names.take('readme')).toBe('readme (2)');
  });
});

describe('entryTime', () => {
  it('reads sort_at as local wall time', () => {
    const t = entryTime('2024-08-01T12:34:56', new Date(0));
    expect([t.getFullYear(), t.getMonth(), t.getDate(), t.getHours(), t.getMinutes()]).toEqual([
      2024, 7, 1, 12, 34,
    ]);
  });

  it('keeps a time before 1980 (the ZIP writer clamps only its DOS field)', () => {
    const t = entryTime('1975-05-01T10:00:00', new Date(0));
    expect(t.getFullYear()).toBe(1975);
  });

  it('falls back to the upload time', () => {
    const created = new Date('2026-12-21T10:00:00Z');
    expect(entryTime(null, created)).toEqual(created);
  });
});
