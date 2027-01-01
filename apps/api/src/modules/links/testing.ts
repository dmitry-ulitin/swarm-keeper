// Test helpers for the links to albums: an archive app with albums and exports, and links opened
// straight into the database.
import type { INestApplication } from '@nestjs/common';
import { type Database, FamilyDb } from '../../database/index.js';
// Test helpers of other modules: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { startAuthApp } from '../identity/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, albumKit } from '../albums/testing.js';
import { AlbumsModule } from '../albums/index.js';
import { AssetsModule } from '../assets/index.js';
import { ExportsModule } from '../exports/index.js';
import { JobsModule } from '../jobs/index.js';
import { StorageModule } from '../storage/index.js';
import { LinksModule } from './links.module.js';
import { newSecret } from './secret.js';

// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
export type { Person } from '../albums/testing.js';

export async function startLinksApp(): Promise<{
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
      LinksModule,
    ],
  });
}

/** `albumKit`, plus links to albums and their ZIPs seeded straight into the database. */
export function linkKit(env: () => { app: INestApplication; db: Database; auth: Auth }) {
  const kit = albumKit(env);

  /** A link to the album opened by `who`, without the route's checks; returns its secret. */
  async function openLink(who: Person, albumId: string): Promise<string> {
    const secret = newSecret();
    await env()
      .app.get(FamilyDb)
      .run(who.ctx, (trx) =>
        trx
          .insertInto('albumLink')
          .values({ familyId: who.ctx.familyId, albumId, secret, openedBy: who.ctx.userId })
          .execute(),
      );
    return secret;
  }

  /** A ZIP of the album's open link, ready unless `o` says otherwise; returns its id. */
  async function seedZip(
    who: Person,
    albumId: string,
    o: {
      status?: 'queued' | 'building' | 'ready' | 'failed' | 'outdated';
      files?: string[];
      storageKey?: string;
      size?: number;
      expiresAt?: Date;
    } = {},
  ): Promise<string> {
    return env()
      .app.get(FamilyDb)
      .run(who.ctx, async (trx) => {
        const link = await trx
          .selectFrom('albumLink')
          .select('id')
          .where('albumId', '=', albumId)
          .executeTakeFirstOrThrow();
        const row = await trx
          .insertInto('albumLinkZip')
          .values({
            ...{ familyId: who.ctx.familyId, linkId: link.id, name: 'a.zip', bytes: 0 },
            ...{ status: 'ready', files: [], ...o, total: o.files?.length ?? 0 },
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return row.id;
      });
  }

  return { ...kit, openLink, seedZip };
}
