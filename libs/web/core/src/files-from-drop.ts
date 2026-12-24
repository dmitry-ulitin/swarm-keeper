const ZIP = /\.zip$/i;
const ARCHIVE = /\.(rar|7z|tar|gz|tgz)$/i;

/** A ZIP by its name: the upload takes the files inside it. */
export function isZip(file: { name: string }): boolean {
  return ZIP.test(file.name);
}

/**
 * An archive the upload does not open (rar, 7z, tar, gz), by its name: the person is told to
 * unpack it.
 */
export function isArchive(file: { name: string }): boolean {
  return ARCHIVE.test(file.name);
}

/** The parts of the File and Directory Entries API a drop walks. */
interface Entry {
  isFile: boolean;
  isDirectory: boolean;
  file?(ok: (file: File) => void, fail?: (error: unknown) => void): void;
  createReader?(): {
    readEntries(ok: (entries: Entry[]) => void, fail?: (e: unknown) => void): void;
  };
}

/**
 * The files of a drop, walking dropped folders. Call it from the drop handler itself: the
 * browser empties `DataTransfer` once the event is over, so its entries are taken at once.
 */
export function filesFromDrop(data: DataTransfer): Promise<File[]> {
  const entries = Array.from(data.items ?? [])
    .filter((item) => item.kind === 'file')
    .map((item) => (item as { webkitGetAsEntry?(): Entry | null }).webkitGetAsEntry?.() ?? null);
  if (entries.length === 0 || entries.some((entry) => entry === null)) {
    return Promise.resolve(Array.from(data.files ?? []));
  }
  return walk(entries as Entry[]);
}

async function walk(entries: Entry[]): Promise<File[]> {
  const out: File[] = [];
  for (const entry of entries) {
    if (entry.isFile && entry.file) {
      out.push(await new Promise<File>((ok, fail) => entry.file!(ok, fail)));
    } else if (entry.isDirectory && entry.createReader) {
      out.push(...(await walk(await readAll(entry.createReader()))));
    }
  }
  return out;
}

/** readEntries returns a folder in batches (100 in Chromium) until an empty one. */
async function readAll(reader: ReturnType<NonNullable<Entry['createReader']>>): Promise<Entry[]> {
  const all: Entry[] = [];
  for (;;) {
    const batch = await new Promise<Entry[]>((ok, fail) => reader.readEntries(ok, fail));
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}
