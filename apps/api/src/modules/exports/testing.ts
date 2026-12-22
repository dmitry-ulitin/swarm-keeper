// Test helpers for the export routes: an archive app with albums and exports.
import type { INestApplication } from '@nestjs/common';
import { type Database, FamilyDb, type FamilyContext } from '../../database/index.js';
// Test helpers of other modules: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { startAuthApp } from '../identity/testing.js';
import { AlbumsModule } from '../albums/index.js';
import { AssetsModule } from '../assets/index.js';
import { JobsModule } from '../jobs/index.js';
import { StorageModule } from '../storage/index.js';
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
