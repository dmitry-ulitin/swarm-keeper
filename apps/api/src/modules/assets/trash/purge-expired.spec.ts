import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../../identity/create-auth.js';
import { BLOB_STORAGE, type BlobStorage } from '../../storage/index.js';
import { peopleKit } from '../people.testing.js';
import { startArchiveApp } from '../testing.js';
import { PurgeExpired } from './purge-expired.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

// It goes through every family that other specs have left in the database.
describe('PurgeExpired', { timeout: 60_000 }, () => {
  const MIN = 60 * 1000;
  const DAY = 24 * 60 * MIN;

  it('purges items deleted more than 30 days ago and keeps younger ones', async () => {
    const member = await newFamily().person();
    const now = new Date();
    const old = await seed(member, { deleted: new Date(now.getTime() - 30 * DAY - MIN) });
    const young = await seed(member, { deleted: new Date(now.getTime() - 30 * DAY + 60 * MIN) });
    await app.get(PurgeExpired).run(now);
    const left = await app
      .get(FamilyDb)
      .run(member.ctx, (trx) => trx.selectFrom('asset').select('id').execute());
    expect(left.map((a) => a.id)).toEqual([young.id]);
    const audit = await app
      .get(FamilyDb)
      .run(member.ctx, (trx) =>
        trx
          .selectFrom('auditEvent')
          .select(['action', 'actorId'])
          .where('targetId', '=', old.id)
          .execute(),
      );
    expect(audit).toEqual([{ action: 'asset.purge', actorId: null }]);
  });

  it('restores marked files of an owner who is a member again, before purging', async () => {
    const fam = newFamily();
    const back = await fam.person();
    const gone = await fam.person();
    const now = new Date();
    const old = new Date(now.getTime() - 31 * DAY);
    const kept = await seed(back, { visibility: 'private', deleted: old });
    const lost = await seed(gone, { visibility: 'private', deleted: old });
    await app
      .get(FamilyDb)
      .run(back.ctx, (trx) =>
        trx
          .updateTable('asset')
          .set({ trashedWithMember: true })
          .where('id', 'in', [kept.id, lost.id])
          .execute(),
      );
    await db
      .deleteFrom('member')
      .where('organizationId', '=', gone.ctx.familyId)
      .where('userId', '=', gone.ctx.userId)
      .execute();
    await app.get(PurgeExpired).run(now);
    const left = await app
      .get(FamilyDb)
      .run(back.ctx, (trx) =>
        trx
          .selectFrom('asset')
          .select(['id', 'deletedAt'])
          .where('id', 'in', [kept.id, lost.id])
          .execute(),
      );
    expect(left).toEqual([{ id: kept.id, deletedAt: null }]);
  });

  it('retries orphaned objects of any family', async () => {
    const member = await newFamily().person();
    const storage = app.get<BlobStorage>(BLOB_STORAGE);
    const key = `families/${member.ctx.familyId}/orphan-test`;
    await storage.put(key, new Uint8Array([1, 2, 3]), 'application/octet-stream');
    await app
      .get(FamilyDb)
      .run(member.ctx, (trx) =>
        trx
          .insertInto('orphanObject')
          .values({ familyId: member.ctx.familyId, storageKey: key })
          .execute(),
      );
    await app.get(PurgeExpired).run(new Date());
    expect(await storage.head(key)).toBeNull();
    const rows = await app
      .get(FamilyDb)
      .run(member.ctx, (trx) => trx.selectFrom('orphanObject').select('id').execute());
    expect(rows).toEqual([]);
  });

  const hiddenAlbum = (
    who: Awaited<ReturnType<ReturnType<typeof newFamily>['person']>>,
    at: Date,
  ) =>
    app.get(FamilyDb).run(who.ctx, (trx) =>
      trx
        .insertInto('album')
        .values({
          familyId: who.ctx.familyId,
          authorId: who.ctx.userId,
          title: 'A',
          visibility: 'private',
          hiddenWithMemberAt: at,
        })
        .returning('id')
        .executeTakeFirstOrThrow(),
    );

  it('erases hidden albums after 30 days with a tombstone, keeps younger ones', async () => {
    const fam = newFamily();
    const gone = await fam.person();
    const stay = await fam.person();
    const now = new Date();
    const old = await hiddenAlbum(gone, new Date(now.getTime() - 30 * DAY - MIN));
    const young = await hiddenAlbum(gone, new Date(now.getTime() - 30 * DAY + 60 * MIN));
    await db
      .deleteFrom('member')
      .where('organizationId', '=', gone.ctx.familyId)
      .where('userId', '=', gone.ctx.userId)
      .execute();
    await app.get(PurgeExpired).run(now);
    const left = await app.get(FamilyDb).run(stay.ctx, async (trx) => ({
      albums: (await trx.selectFrom('album').select('id').execute()).map((a) => a.id),
      tombstones: await trx
        .selectFrom('tombstone')
        .select(['entityType', 'entityId'])
        .where('entityId', 'in', [old.id, young.id])
        .execute(),
    }));
    expect(left).toEqual({
      albums: [young.id],
      tombstones: [{ entityType: 'album', entityId: old.id }],
    });
  });

  it('gives a member who came back their hidden albums, even with no files', async () => {
    const back = await newFamily().person();
    const album = await hiddenAlbum(back, new Date(Date.now() - 40 * DAY));
    await app.get(PurgeExpired).run(new Date());
    const row = await app
      .get(FamilyDb)
      .run(back.ctx, (trx) =>
        trx
          .selectFrom('album')
          .select('hiddenWithMemberAt')
          .where('id', '=', album.id)
          .executeTakeFirst(),
      );
    expect(row).toEqual({ hiddenWithMemberAt: null });
  });
});
