import { readFileSync } from 'node:fs';
import type { Download } from '@playwright/test';
import yauzl from 'yauzl';
import yazl from 'yazl';

export const fixture = (name: string) =>
  readFileSync(new URL(`../../api/test/fixtures/${name}`, import.meta.url));

/** Bytes after a JPEG's end marker are ignored by decoders: a fresh sha256, the same image. */
export const uniqueJpeg = (tag: string, name = 'no-offset.jpg') =>
  Buffer.concat([fixture(name), Buffer.from(tag)]);

/** Photos of real faces, by apps/api/test/fixtures/README.md: Eileen Collins is on the first three. */
export type FacePhoto = 'collins-1998' | 'crew-1994' | 'crew-2005' | 'williams-2004' | 'crew-2012';

/** A ZIP of `entries`: the first is stored, the rest are compressed. */
export async function zipOf(entries: Record<string, Buffer>): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  Object.entries(entries).forEach(([name, bytes], n) =>
    zip.addBuffer(bytes, name, { compress: n > 0 }),
  );
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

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
