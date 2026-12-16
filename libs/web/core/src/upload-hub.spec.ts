import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { filesFromDrop, isArchive } from './files-from-drop';
import { UploadHub } from './upload-hub';

const file = (name: string) => new File(['x'], name);

describe('UploadHub', () => {
  it('hands enqueued files to subscribers', () => {
    const hub = TestBed.inject(UploadHub);
    const got: string[][] = [];
    hub.requests.subscribe((files) => got.push(files.map((f) => f.name)));
    hub.enqueue([file('a.jpg'), file('b.jpg')]);
    hub.enqueue([]);
    expect(got).toEqual([['a.jpg', 'b.jpg']]);
  });

  it('bumps changed on notifyChanged', () => {
    const hub = TestBed.inject(UploadHub);
    const before = hub.changed();
    hub.notifyChanged();
    expect(hub.changed()).toBe(before + 1);
  });
});

/** A fake FileSystemEntry tree, as webkitGetAsEntry returns. */
function fileEntry(f: File) {
  return { isFile: true, isDirectory: false, file: (ok: (f: File) => void) => ok(f) };
}
function dirEntry(children: unknown[]) {
  return {
    isFile: false,
    isDirectory: true,
    createReader: () => {
      // readEntries returns batches until an empty one, like Chromium's 100-entry pages.
      const batches = [children.slice(0, 1), children.slice(1), []];
      return { readEntries: (ok: (e: unknown[]) => void) => ok(batches.shift() ?? []) };
    },
  };
}

describe('filesFromDrop', () => {
  it('walks dropped folders', async () => {
    const a = file('a.jpg');
    const b = file('b.heic');
    const c = file('c.mp4');
    const data = {
      items: [
        { kind: 'file', webkitGetAsEntry: () => fileEntry(a) },
        {
          kind: 'file',
          webkitGetAsEntry: () => dirEntry([fileEntry(b), dirEntry([fileEntry(c)])]),
        },
      ],
      files: [a],
    } as unknown as DataTransfer;
    expect((await filesFromDrop(data)).map((f) => f.name)).toEqual(['a.jpg', 'b.heic', 'c.mp4']);
  });

  it('tells archives apart, by extension', () => {
    for (const name of ['photos.zip', 'Trip.ZIP', 'a.rar', 'a.7z', 'a.tar', 'a.tar.gz', 'a.tgz']) {
      expect(isArchive({ name }), name).toBe(true);
    }
    for (const name of ['a.jpg', 'zip', 'a.zip.jpg', 'a.heic']) {
      expect(isArchive({ name }), name).toBe(false);
    }
  });

  it('falls back to the file list without entries', async () => {
    const a = file('a.jpg');
    const data = { items: [], files: [a] } as unknown as DataTransfer;
    expect(await filesFromDrop(data)).toEqual([a]);
  });
});
