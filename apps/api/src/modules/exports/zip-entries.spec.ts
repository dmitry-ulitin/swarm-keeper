import { describe, expect, it } from 'vitest';
import { cleanName, exportFileName } from './zip-entries.js';

describe('cleanName', () => {
  it('turns separators into underscores and drops leading dots and control characters', () => {
    expect(cleanName('../a/b\\c.jpg')).toBe('a_b_c.jpg');
    expect(cleanName('.hidden')).toBe('hidden');
    expect(cleanName('a\u0000b\u001fc.png')).toBe('abc.png');
    expect(cleanName('  Лето 2024.heic ')).toBe('Лето 2024.heic');
  });

  it('gives a name that cleans to nothing a placeholder', () => {
    expect(cleanName('')).toBe('file');
    expect(cleanName('...')).toBe('file');
    expect(cleanName('/')).toBe('file');
    expect(cleanName('_DSC0001.ARW')).toBe('_DSC0001.ARW');
  });
});

describe('exportFileName', () => {
  it('names an album after its title', () => {
    expect(exportFileName({ kind: 'album', title: 'Лето/2024', createdAt: new Date() })).toBe(
      'Лето_2024.zip',
    );
    expect(exportFileName({ kind: 'album', title: '..', createdAt: new Date() })).toBe(
      'album.zip',
    );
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
