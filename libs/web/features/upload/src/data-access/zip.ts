import {
  BlobReader,
  BlobWriter,
  type Entry,
  type FileEntry,
  ZipReader,
  configure,
} from '@zip.js/zip.js';
import { type ReadZip, type UploadSource, ZipEntryError } from './zip-reader';

// The browser's own DecompressionStream does the work, off the main thread already.
configure({ useWebWorkers: false });

/** The library does not compare checksums unless asked. */
const CHECKED = { checkSignature: true };
const STORED = 0;

/** What macOS and Windows leave in archives. */
const SYSTEM = /(^|\/)(__MACOSX\/|\._[^/]*$|\.DS_Store$|Thumbs\.db$)/i;

/**
 * Lists the files of a ZIP by reading only its table of contents. Each file is taken out by its
 * `open()`. Folders and system leftovers are left out.
 */
export const readZip: ReadZip = async (file) => {
  const entries = await new ZipReader(new BlobReader(file), { decodeText }).getEntries();
  if (entries.some((entry) => entry.encrypted)) throw new Error('The ZIP has a password');
  return entries.filter(isFile).flatMap((entry): UploadSource[] => {
    const path = entry.filename.replaceAll('\\', '/');
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (!name || SYSTEM.test(path)) return [];
    return [
      {
        name,
        size: entry.uncompressedSize,
        modifiedAt: dateOf(entry),
        open: () => open(file, entry, name),
      },
    ];
  });
};

function isFile(entry: Entry): entry is FileEntry {
  return !entry.directory;
}

/**
 * Names without the UTF-8 flag: macOS writes UTF-8 all the same, and Russian Windows its DOS
 * code page.
 */
function decodeText(bytes: Uint8Array, encoding: string): string {
  if (encoding.toLowerCase() === 'utf-8') return new TextDecoder().decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('ibm866').decode(bytes);
  }
}

/**
 * The exact time when the ZIP has one, else its local time read in this zone. The ZIP format's
 * first day means "no date"; the server refuses dates in the future (a local time from a zone
 * ahead of this one).
 */
function dateOf(entry: FileEntry): Date | null {
  const time = entry.lastModDate.getTime();
  const known = time >= new Date(1980, 0, 2).getTime() && time <= Date.now();
  return known ? entry.lastModDate : null;
}

async function open(zip: File, entry: FileEntry, name: string): Promise<File> {
  try {
    if (entry.compressionMethod !== STORED) {
      return new File([await entry.getData(new BlobWriter(), CHECKED)], name);
    }
    // Stored bytes are a slice of the ZIP: check them without keeping them.
    await entry.getData(new WritableStream(), CHECKED);
    const start = entry.localDirectory?.dataOffset;
    if (start === undefined) throw new Error('No local header');
    return new File([zip.slice(start, start + entry.compressedSize)], name);
  } catch (error) {
    // The ZIP itself can't be read (moved or deleted since): not this entry's fault.
    if (error instanceof DOMException) throw error;
    throw new ZipEntryError(String(error));
  }
}
