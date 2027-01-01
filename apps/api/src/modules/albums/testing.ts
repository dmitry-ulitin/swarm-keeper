// Test helpers for the album routes: an archive app with albums, and albums made through the API.
import type { INestApplication } from '@nestjs/common';
import { type Database, FamilyDb } from '../../database/index.js';
// Test helpers of other modules: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { startAuthApp } from '../identity/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
import { AssetsModule } from '../assets/index.js';
import { JobsModule } from '../jobs/index.js';
import { StorageModule } from '../storage/index.js';
import { AlbumsModule } from './albums.module.js';

// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
export type { Person } from '../assets/people.testing.js';

export async function startAlbumsApp(): Promise<{
  app: INestApplication;
  db: Database;
  auth: Auth;
}> {
  return startAuthApp([], {
    imports: [StorageModule, JobsModule.forRoot({ worker: false }), AssetsModule, AlbumsModule],
  });
}

export interface AlbumBody {
  id: string;
  title: string;
  visibility: 'private' | 'family';
  authorId: string | null;
  coverAssetId: string | null;
  count: number;
  ownPrivateCount: number;
  createdAt: string;
  canEdit: boolean;
  canDelete: boolean;
  canAdd: boolean;
  canChangeVisibility: boolean;
  linkOpen: boolean;
  canOpenLink: boolean;
  canCloseLink: boolean;
}

/** `peopleKit`, plus albums created through the API and links seeded straight into the database. */
export function albumKit(env: () => { app: INestApplication; db: Database; auth: Auth }) {
  const kit = peopleKit(env);

  async function album(
    who: Person,
    o: { title?: string; visibility?: 'private' | 'family' } = {},
  ): Promise<AlbumBody> {
    const res = await who
      .post('/albums', { title: o.title ?? 'Trip', visibility: o.visibility ?? 'family' })
      .expect(201);
    return res.body as AlbumBody;
  }

  /** A link added by `who`, without the route's checks. */
  async function link(who: Person, albumId: string, assetId: string): Promise<string> {
    return env()
      .app.get(FamilyDb)
      .run(who.ctx, async (trx) => {
        const row = await trx
          .insertInto('albumAsset')
          .values({ familyId: who.ctx.familyId, albumId, assetId, addedBy: who.ctx.userId })
          .returning('id')
          .executeTakeFirstOrThrow();
        return row.id;
      });
  }

  return { ...kit, album, link };
}
