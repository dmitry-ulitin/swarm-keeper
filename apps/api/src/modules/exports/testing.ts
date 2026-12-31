// Test helpers for the export routes: an archive app with albums and exports.
import { readFile } from 'node:fs/promises';
import type { INestApplication } from '@nestjs/common';
import yauzl from 'yauzl';
import { type Database, FamilyDb, type FamilyContext } from '../../database/index.js';
// Test helpers of other modules: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { startAuthApp } from '../identity/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Person, Seed } from '../assets/people.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { fixture } from '../assets/testing.js';
import { AlbumsModule } from '../albums/index.js';
import { AssetsModule } from '../assets/index.js';
import { JobsModule } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, StorageModule } from '../storage/index.js';
import { ExportsModule } from './exports.module.js';

export async function startExportsApp(): Promise<{
  app: INestApplication;
  db: Database;
  auth: Auth;
}> {
  return startAuthApp([], {
    imports: [
      StorageModule,
      JobsModule.forRoot({ worker: false }),
      AssetsModule,
      AlbumsModule,
      ExportsModule,
    ],
  });
}

export interface ExportBody {
  id: string;
  kind: 'selection' | 'album' | 'mine' | 'family' | 'departed';
  name: string;
  format: 'original' | 'jpeg';
  status: 'queued' | 'building' | 'ready' | 'failed' | 'cancelled';
  done: number;
  total: number;
  skipped: number;
  keptOriginal: number;
  size: number | null;
  error: string | null;
  createdAt: string;
  readyAt: string | null;
  expiresAt: string | null;
  parts: { number: number; size: number | null; status: 'queued' | 'building' | 'ready' }[];
}

/** The export row as stored, read inside the requester's family. */
export function exportRow(app: INestApplication, ctx: FamilyContext, id: string) {
  return app
    .get(FamilyDb)
    .run(ctx, (trx) =>
      trx.selectFrom('export').selectAll().where('id', '=', id).executeTakeFirst(),
    );
}

/** Seeds an asset whose bytes are a fixture, stored where its blob says. */
export function storedKit(
  app: () => INestApplication,
  seed: (who: Person, o?: Seed) => Promise<{ id: string; blobId: string }>,
) {
  return async (
    who: Person,
    file: string,
    o: Seed & { mime: string },
  ): Promise<{ id: string; blobId: string; bytes: Buffer }> => {
    const bytes = await readFile(fixture(file));
    const { id, blobId } = await seed(who, { name: file, size: bytes.length, ...o });
    const blob = await app()
      .get(FamilyDb)
      .run(who.ctx, (trx) =>
        trx
          .selectFrom('blob')
          .select('storageKey')
          .where('id', '=', blobId)
          .executeTakeFirstOrThrow(),
      );
    await app().get<BlobStorage>(BLOB_STORAGE).put(blob.storageKey, bytes, o.mime);
    return { id, blobId, bytes };
  };
}

export interface ZipEntry {
  name: string;
  bytes: Buffer;
  time: Date;
}

/** The entries of a stored ZIP, in order. */
export async function zipEntries(storage: BlobStorage, key: string): Promise<ZipEntry[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of await storage.read(key)) chunks.push(chunk as Buffer);
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.fromBuffer(Buffer.concat(chunks), { lazyEntries: true }, (e, z) =>
      e ? reject(e) : resolve(z),
    ),
  );
  const out: ZipEntry[] = [];
  await new Promise<void>((resolve, reject) => {
    zip.on('entry', (entry: yauzl.Entry) => {
      zip.openReadStream(entry, (e, stream) => {
        if (e) return reject(e);
        const parts: Buffer[] = [];
        stream.on('data', (c: Buffer) => parts.push(c));
        stream.on('end', () => {
          out.push({
            name: entry.fileName,
            bytes: Buffer.concat(parts),
            time: entry.getLastModDate(),
          });
          zip.readEntry();
        });
      });
    });
    zip.on('end', resolve);
    zip.on('error', reject);
    zip.readEntry();
  });
  return out;
}
