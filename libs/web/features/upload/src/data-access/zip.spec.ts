import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorKey } from './upload-errors';
import { readZip } from './zip';
import { ZipEntryError } from './zip-reader';
import { makeZip } from './zip-testing';

const names = async (zip: File) => (await readZip(zip)).map((source) => source.name);
const bytesOf = async (file: File) => new Uint8Array(await file.arrayBuffer());
const text = async (file: File) => new TextDecoder().decode(await file.arrayBuffer());

/** Where `needle` starts in `bytes`, from `from`; -1 when it does not. */
function indexOf(bytes: Uint8Array, needle: Uint8Array, from = 0): number {
  for (let at = from; at <= bytes.length - needle.length; at++) {
    if (needle.every((byte, i) => bytes[at + i] === byte)) return at;
  }
  return -1;
}

/** The ZIP with `from` in its names replaced by bytes of the same length, not flagged as UTF-8. */
async function rename(zip: File, from: string, to: Uint8Array): Promise<File> {
  const bytes = await bytesOf(zip);
  const needle = new TextEncoder().encode(from);
  expect(to.length).toBe(needle.length);
  for (let at = indexOf(bytes, needle); at >= 0; at = indexOf(bytes, needle, at + 1)) {
    bytes.set(to, at);
  }
  // The flags sit 6 bytes into a local header and 8 bytes into a central one.
  for (const [signature, flags] of [
    [[0x50, 0x4b, 3, 4], 6],
    [[0x50, 0x4b, 1, 2], 8],
  ] as const) {
    const header = new Uint8Array(signature);
    for (let at = indexOf(bytes, header); at >= 0; at = indexOf(bytes, header, at + 1)) {
      bytes[at + flags + 1]! &= ~0x08;
    }
  }
  return new File([bytes], zip.name);
}

describe('readZip', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lists stored and compressed files and gives back their bytes', async () => {
    const long = 'photo '.repeat(500);
    const sources = await readZip(
      await makeZip([
        { name: 'Альбом/a.jpg', data: 'stored bytes', level: 0 },
        { name: 'b.jpg', data: long, level: 6 },
      ]),
    );
    expect(sources.map(({ name, size }) => ({ name, size }))).toEqual([
      { name: 'a.jpg', size: 12 },
      { name: 'b.jpg', size: long.length },
    ]);
    const files = await Promise.all(sources.map((source) => source.open()));
    expect(files.map((file) => file.name)).toEqual(['a.jpg', 'b.jpg']);
    expect(await text(files[0]!)).toBe('stored bytes');
    expect(await text(files[1]!)).toBe(long);
  });

  it('takes a name after a backslash too', async () => {
    expect(await names(await makeZip([{ name: 'Album\\a.jpg' }]))).toEqual(['a.jpg']);
  });

  it.each(['/bcdefgh', '../defgh', 'C:\\defgh', 'C:/defgh', '\\bcdefgh'])(
    'takes the photo at an odd path, %s, and the ones beside it',
    async (path) => {
      const zip = await makeZip([{ name: 'AAAAAAAA.jpg', data: 'x' }, { name: 'ok.jpg' }]);
      const odd = await rename(zip, 'AAAAAAAA', new TextEncoder().encode(path));
      expect(await names(odd)).toEqual([`${path.split(/[\\/]/).at(-1)}.jpg`, 'ok.jpg']);
    },
  );

  it('lets the page work while it checks a big stored file', async () => {
    const [big] = await readZip(await makeZip([{ name: 'a.mp4', data: 'x'.repeat(4_000_000) }]));
    // Every look at the clock finds 20 ms gone: longer than a frame.
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 20));
    const pause = vi.spyOn(globalThis, 'setTimeout');
    expect((await big!.open()).size).toBe(4_000_000);
    expect(pause.mock.calls.length).toBeGreaterThan(1);
  });

  it('leaves out folders and system files', async () => {
    const zip = await makeZip(
      [
        'dir/',
        '__MACOSX/._a.jpg',
        '__MACOSX/b.jpg',
        '._a.jpg',
        '.DS_Store',
        'Thumbs.db',
        'a.jpg',
      ].map((name) => ({ name })),
    );
    expect(await names(zip)).toEqual(['a.jpg']);
  });

  it('reads Cyrillic names written without the UTF-8 flag', async () => {
    const zip = await makeZip([{ name: 'AAAAAAAA.jpg', data: 'x' }]);
    expect(await names(await rename(zip, 'AAAAAAAA', new TextEncoder().encode('Фото')))).toEqual([
      'Фото.jpg',
    ]);
    const short = await makeZip([{ name: 'AAAA.jpg', data: 'x' }]);
    const cp866 = new Uint8Array([0x94, 0xae, 0xe2, 0xae]);
    expect(await names(await rename(short, 'AAAA', cp866))).toEqual(['Фото.jpg']);
  });

  it('keeps the exact time, and reads a local one in this zone', async () => {
    const exact = new Date('2020-05-06T07:08:09Z');
    const local = new Date(2019, 5, 1, 12, 0, 0);
    const sources = await readZip(
      await makeZip([
        { name: 'a.jpg', date: exact },
        { name: 'b.jpg', date: local, exactDate: false },
      ]),
    );
    expect(sources.map((source) => source.modifiedAt)).toEqual([exact, local]);
  });

  it('has no date for January 1, 1980, nor for one in the future', async () => {
    const sources = await readZip(
      await makeZip([
        { name: 'a.jpg', date: new Date(1980, 0, 1), exactDate: false },
        { name: 'b.jpg', date: new Date(Date.now() + 5 * 60 * 60 * 1000) },
      ]),
    );
    expect(sources.map((source) => source.modifiedAt)).toEqual([null, null]);
  });

  it.each([0, 6] as const)('fails only the damaged file (level %i)', async (level) => {
    const data = 'abcdefghijklmnopqrstuvwxyz0123456789'.repeat(level ? 20 : 1);
    const zip = await makeZip([
      { name: 'a.jpg', data, level },
      { name: 'b.jpg', data: 'fine' },
    ]);
    const bytes = await bytesOf(zip);
    // Into the first file's data: past its 30-byte header, name and extra field.
    const start = 30 + bytes[26]! + bytes[28]!;
    bytes[start + 10]! ^= 0xff;
    const [bad, good] = await readZip(new File([bytes], 'photos.zip'));
    const error = await bad!.open().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ZipEntryError);
    expect(errorKey(error)).toBe('unpack');
    expect(await text(await good!.open())).toBe('fine');
  });

  it('refuses a damaged ZIP, a file that is not a ZIP, and a password', async () => {
    const zip = await makeZip([{ name: 'a.jpg' }]);
    const truncated = new File([(await bytesOf(zip)).slice(0, -30)], 'photos.zip');
    await expect(readZip(truncated)).rejects.toThrow();
    await expect(readZip(new File(['not a zip'], 'photos.zip'))).rejects.toThrow();
    const locked = await makeZip([{ name: 'a.jpg' }, { name: 'b.jpg', password: 'secret' }]);
    await expect(readZip(locked)).rejects.toThrow();
  });
});
