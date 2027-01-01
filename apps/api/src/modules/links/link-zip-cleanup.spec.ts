import type { INestApplication } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DB, Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { LinkZipCleanup } from './link-zip-cleanup.js';
import { type Person, linkKit, startLinksApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
let storage: BlobStorage;
const { newFamily, album, openLink, seedZip, inFamily } = linkKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startLinksApp());
  storage = app.get<BlobStorage>(BLOB_STORAGE);
});
afterAll(() => app.close());

const DAY = 86_400_000;
const HOUR = 3_600_000;

async function linked(who: Person): Promise<string> {
  const { id } = await album(who);
  await openLink(who, id);
  return id;
}

/** A ZIP with a stored object, last touched `age` ago. */
async function zipIn(
  who: Person,
  albumId: string,
  o: {
    status: 'queued' | 'building' | 'ready' | 'failed' | 'outdated';
    age?: number;
    expiresIn?: number;
  },
): Promise<{ id: string; key: string }> {
  const key = `exports/${who.ctx.familyId}/link-${crypto.randomUUID()}.zip`;
  await storage.put(key, new Uint8Array([80, 75, 5, 6]), 'application/zip');
  const id = await seedZip(who, albumId, {
    status: o.status,
    storageKey: key,
    ...(o.status === 'ready' && { expiresAt: new Date(Date.now() + (o.expiresIn ?? 6 * DAY)) }),
  });
  await inFamily(who, (trx) =>
    trx
      .updateTable('albumLinkZip')
      .set({ updatedAt: new Date(Date.now() - (o.age ?? 0)) })
      .where('id', '=', id)
      .execute(),
  );
  return { id, key };
}

const rowOf = (who: Person, id: string) =>
  inFamily(who, (trx) =>
    trx.selectFrom('albumLinkZip').selectAll().where('id', '=', id).executeTakeFirst(),
  );

describe('LinkZipCleanup', () => {
  it('deletes expired, failed and outdated ones, and all ready but the newest', async () => {
    const me = await newFamily().person();
    const one = await linked(me);
    const two = await linked(me);
    const three = await linked(me);
    const old = DAY + HOUR;
    const gone = [
      await zipIn(me, one, { status: 'ready', age: old }),
      await zipIn(me, one, { status: 'failed', age: old }),
      await zipIn(me, one, { status: 'outdated', age: old }),
      await zipIn(me, two, { status: 'ready', expiresIn: -HOUR }),
    ];
    const kept = [
      // Replaced by a newer one only today: a friend may have just waited for it.
      await zipIn(me, one, { status: 'ready', age: HOUR }),
      // The newest ready one of its link stays until it expires, however old.
      await zipIn(me, one, { status: 'ready', age: 5 * DAY }),
      await zipIn(me, three, { status: 'ready', age: 5 * DAY }),
      await zipIn(me, one, { status: 'failed', age: HOUR }),
      await zipIn(me, one, { status: 'outdated', age: HOUR }),
    ];

    await app.get(LinkZipCleanup).run();

    for (const { id, key } of gone) {
      expect(await rowOf(me, id)).toBeUndefined();
      expect(await storage.head(key)).toBeNull();
    }
    for (const { id, key } of kept) {
      expect(await rowOf(me, id)).toBeDefined();
      expect(await storage.head(key)).not.toBeNull();
    }
  });

  it('gives up one untouched for two days', async () => {
    const me = await newFamily().person();
    const stuck = [
      await zipIn(me, await linked(me), { status: 'building', age: 2 * DAY + HOUR }),
      await zipIn(me, await linked(me), { status: 'queued', age: 2 * DAY + HOUR }),
    ];
    const live = await zipIn(me, await linked(me), { status: 'building', age: DAY + HOUR });

    await app.get(LinkZipCleanup).run();

    for (const { id, key } of stuck) {
      expect(await rowOf(me, id)).toMatchObject({ status: 'failed', storageKey: null });
      expect(await storage.head(key)).toBeNull();
    }
    expect(await rowOf(me, live.id)).toMatchObject({ status: 'building' });
    expect(await storage.head(live.key)).not.toBeNull();
  });

  it('closing a link meanwhile locks its ZIPs in the same order', async () => {
    const who = await newFamily().person();
    const albumId = await linked(who);
    const older = await seedZip(who, albumId);
    const newer = await seedZip(who, albumId);
    const lock = (trx: Transaction<DB>, id: string) =>
      trx.selectFrom('albumLinkZip').select('id').where('id', '=', id).forUpdate();
    let closing: Promise<unknown> = Promise.resolve();
    await inFamily(who, async (trx) => {
      // As the clean-up: the newest first.
      await lock(trx, newer).execute();
      closing = who.del(`/albums/${albumId}/link`).expect(204).then();
      await vi.waitFor(async () => {
        const { rows } = await sql`select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and query like '%album_link_zip%'`.execute(db);
        expect(rows).toHaveLength(1);
      });
      // Closing waits for the newer one and does not hold the older one.
      expect(await lock(trx, older).noWait().execute()).toEqual([{ id: older }]);
    });
    await closing;
    expect(await rowOf(who, older)).toBeUndefined();
  });
});
