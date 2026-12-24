import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';

export interface TestEntry {
  /** A name ending with `/` makes a folder. */
  name: string;
  data?: string;
  /** 0 stores the file, 6 compresses it. */
  level?: 0 | 6;
  date?: Date;
  /** false: only the DOS local time is written. */
  exactDate?: boolean;
  password?: string;
}

/** A ZIP for tests. */
export async function makeZip(entries: readonly TestEntry[], name = 'photos.zip'): Promise<File> {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const entry of entries) {
    const directory = entry.name.endsWith('/');
    await zip.add(entry.name, directory ? undefined : new TextReader(entry.data ?? entry.name), {
      directory,
      level: entry.level ?? 0,
      extendedTimestamp: entry.exactDate ?? true,
      ...(entry.date && { lastModDate: entry.date }),
      ...(entry.password && { password: entry.password }),
    });
  }
  return new File([(await zip.close()) as Uint8Array<ArrayBuffer>], name, {
    type: 'application/zip',
  });
}
