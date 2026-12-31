import { DestroyRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { filesFromDrop, isArchive, isZip } from './files-from-drop';
import { UploadHub } from './upload-hub';

const file = (name: string) => new File(['x'], name);

describe('UploadHub', () => {
  it('hands enqueued files to subscribers', () => {
    const hub = TestBed.inject(UploadHub);
    const got: { names: string[]; kind?: string }[] = [];
    hub.requests.subscribe((r) => got.push({ names: r.files.map((f) => f.name), kind: r.kind }));
    void hub.enqueue([file('a.jpg'), file('b.jpg')]);
    void hub.enqueue([]);
    void hub.enqueue([file('c.pdf')], { kind: 'document' });
    expect(got).toEqual([
      { names: ['a.jpg', 'b.jpg'], kind: undefined },
      { names: ['c.pdf'], kind: 'document' },
    ]);
  });

  it('answers how many files the queue took, all of them when nobody says', async () => {
    const hub = TestBed.inject(UploadHub);
    expect(await hub.enqueue([file('a.jpg'), file('b.txt')])).toBe(2);
    const sub = hub.requests.subscribe((r) => r.taken?.(Promise.resolve(1)));
    expect(await hub.enqueue([file('a.jpg'), file('b.txt')])).toBe(1);
    expect(await hub.enqueue([])).toBe(0);
    sub.unsubscribe();
  });

  it('hands over pages as documents and answers the pictures they became', async () => {
    const hub = TestBed.inject(UploadHub);
    // Nobody says: nothing is known of them.
    expect(await hub.uploadPages([file('a.jpg')])).toEqual([null]);
    const sub = hub.requests.subscribe((r) => {
      expect(r.kind).toBe('document');
      r.assets?.(Promise.resolve(['x', null]));
    });
    expect(await hub.uploadPages([file('a.jpg'), file('b.jpg')])).toEqual(['x', null]);
    expect(await hub.uploadPages([])).toEqual([]);
    sub.unsubscribe();
  });

  it('makes documents while a documents page is shown, photos otherwise', () => {
    const hub = TestBed.inject(UploadHub);
    expect(hub.pageKind()).toBeUndefined();
    const pages = [0, 1].map(() => {
      const listeners: (() => void)[] = [];
      const ref = { onDestroy: (fn: () => void) => listeners.push(fn) } as unknown as DestroyRef;
      hub.uploadDocumentsHere(ref);
      return () => listeners.forEach((fn) => fn());
    });
    expect(hub.pageKind()).toBe('document');
    // The next documents page may appear before the last one is gone.
    pages[0]!();
    expect(hub.pageKind()).toBe('document');
    pages[1]!();
    expect(hub.pageKind()).toBeUndefined();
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

  it('tells a ZIP, which is unpacked, from the archives that are not', () => {
    for (const name of ['photos.zip', 'Trip.ZIP']) {
      expect(isZip({ name }), name).toBe(true);
      expect(isArchive({ name }), name).toBe(false);
    }
    for (const name of ['a.rar', 'a.7z', 'a.tar', 'a.tar.gz', 'a.tgz']) {
      expect(isArchive({ name }), name).toBe(true);
      expect(isZip({ name }), name).toBe(false);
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
