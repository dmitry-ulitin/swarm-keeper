import { readFileSync } from 'node:fs';
import type { Download } from '@playwright/test';
import yauzl from 'yauzl';

export const fixture = (name: string) =>
  readFileSync(new URL(`../../api/test/fixtures/${name}`, import.meta.url));

/** Bytes after a JPEG's end marker are ignored by decoders: a fresh sha256, the same image. */
export const uniqueJpeg = (tag: string) =>
  Buffer.concat([fixture('no-offset.jpg'), Buffer.from(tag)]);

/** A downloaded ZIP's entries: name and bytes. */
export async function zipEntries(download: Download): Promise<Map<string, Buffer>> {
  const path = await download.path();
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      const out = new Map<string, Buffer>();
      zip.on('entry', (entry: yauzl.Entry) => {
        zip.openReadStream(entry, (err, stream) => {
          if (err) return reject(err);
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => {
            out.set(entry.fileName, Buffer.concat(chunks));
            zip.readEntry();
          });
        });
      });
      zip.on('end', () => resolve(out));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}
