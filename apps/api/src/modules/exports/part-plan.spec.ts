import { describe, expect, it } from 'vitest';
import { type PlanFile, planParts, sidecarName } from './part-plan.js';

const GiB = 2 ** 30;
let n = 0;
const file = (o: Partial<PlanFile> = {}): PlanFile => ({
  id: `id-${++n}`,
  originalName: 'a.jpg',
  kind: 'photo',
  sortAt: '2024-05-01 10:00:00',
  createdAt: new Date('2026-01-02T03:04:05Z'),
  bytes: 1,
  ...o,
});
const sizes = (files: PlanFile[]) => planParts(files).map((p) => p.assetIds.length);
const names = (files: PlanFile[]) => planParts(files).flatMap((p) => p.entryNames);

describe('planParts', () => {
  it('puts photos and videos in a folder per year and documents apart', () => {
    expect(
      names([
        file(),
        file({ originalName: 'b.mp4', kind: 'video', sortAt: '1998-12-31 23:59:59' }),
        file({ originalName: 'c.jpg', sortAt: null }),
        file({ originalName: 'p.pdf', kind: 'document' }),
      ]),
    ).toEqual(['2024/a.jpg', '1998/b.mp4', '2026/c.jpg', 'Documents/p.pdf']);
  });

  it('starts a new part when the next file would pass 10 GiB', () => {
    const files = [1, 2, 3].map(() => file({ bytes: 6 * GiB }));
    expect(sizes(files)).toEqual([1, 1, 1]);
    expect(sizes([file({ bytes: 5 * GiB }), file({ bytes: 5 * GiB }), file()])).toEqual([2, 1]);
  });

  it('gives a file larger than a part a part of its own', () => {
    const parts = planParts([file(), file({ bytes: 12 * GiB }), file()]);
    expect(parts.map((p) => p.bytes)).toEqual([1, 12 * GiB, 1]);
  });

  it('holds at most 5000 files in a part', () => {
    expect(sizes(Array.from({ length: 5001 }, () => file()))).toEqual([5000, 1]);
  });

  it('keeps names unique across parts, so all of them unpack into one folder', () => {
    const files = [1, 2].map(() => file({ originalName: 'IMG_0001.jpg', bytes: 6 * GiB }));
    expect(planParts(files).map((p) => p.entryNames)).toEqual([
      ['2024/IMG_0001.jpg'],
      ['2024/IMG_0001 (2).jpg'],
    ]);
  });

  it('keeps names apart that differ only in their Unicode form: a Mac takes them for one', () => {
    const files = ['NFC', 'NFD'].map((form) =>
      file({ originalName: 'Договор найма.pdf'.normalize(form), kind: 'document' }),
    );
    expect(names(files)).toEqual([
      'Documents/Договор найма.pdf'.normalize('NFC'),
      'Documents/Договор найма (2).pdf'.normalize('NFC'),
    ]);
  });

  it('never gives a file the name of a sidecar, or a sidecar the name of a file', () => {
    for (const order of [
      ['a.jpg', 'a.jpg.json'],
      ['a.jpg.json', 'a.jpg'],
    ]) {
      const taken = names(order.map((originalName) => file({ originalName })));
      const all = [...taken, ...taken.map(sidecarName)];
      expect(new Set(all).size).toBe(4);
    }
  });

  describe('pages of a document (A8d)', () => {
    const page = (document: string, title: string, number: number, pages = 2, name = 'a.jpg') =>
      file({ originalName: name, kind: 'page', page: { document, title, number, pages } });

    it('go into its folder, numbered', () => {
      const files = [
        page('d', 'ID card', 1, 2, 'front.jpg'),
        page('d', 'ID card', 2, 2, 'back.jpg'),
        file({ originalName: 'p.pdf', kind: 'document' }),
      ];
      expect(names(files)).toEqual([
        'Documents/ID card/01 front.jpg',
        'Documents/ID card/02 back.jpg',
        'Documents/p.pdf',
      ]);
      expect(names([page('e', 'Book', 7, 100)])).toEqual(['Documents/Book/007 a.jpg']);
    });

    it('never share a folder with those of another, or its name with a file', () => {
      const files = [
        file({ originalName: 'Lease 12.05', kind: 'document' }),
        page('a', 'Lease 12.05', 1),
        page('a', 'Lease 12.05', 2),
        page('b', 'lease 12.05', 1),
        page('c', '../..', 1),
        page('d', 'End.', 1),
      ];
      expect(names(files)).toEqual([
        'Documents/Lease 12.05',
        'Documents/Lease 12.05 (2)/01 a.jpg',
        'Documents/Lease 12.05 (2)/02 a.jpg',
        'Documents/lease 12.05 (3)/01 a.jpg',
        'Documents/file/01 a.jpg',
        'Documents/End/01 a.jpg',
      ]);
    });

    it('keep their folder in the next part', () => {
      const files = [1, 2].map((n) => ({ ...page('d', 'ID card', n), bytes: 6 * GiB }));
      expect(planParts(files).map((p) => p.entryNames)).toEqual([
        ['Documents/ID card/01 a.jpg'],
        ['Documents/ID card/02 a.jpg'],
      ]);
    });
  });

  it('plans nothing for no files', () => {
    expect(planParts([])).toEqual([]);
  });
});
