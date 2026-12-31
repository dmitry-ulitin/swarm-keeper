import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../../identity/create-auth.js';
import { type Person, peopleKit } from '../people.testing.js';
import { startArchiveApp, withCopy } from '../testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const timelineIds = async (who: Person) =>
  ((await who.get('/timeline').expect(200)).body.items as { id: string }[]).map((i) => i.id);

const assetRow = (who: Person, id: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('asset')
        .select(['deletedAt', 'deletedBy'])
        .where('id', '=', id)
        .executeTakeFirst(),
    );

const audit = (who: Person, id: string, action: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select('actorId')
        .where('targetId', '=', id)
        .where('action', '=', action)
        .execute(),
    );

describe('delete and restore', () => {
  it('a member deletes own assets and they leave the timeline', async () => {
    const member = await newFamily().person();
    const a = await seed(member);
    const b = await seed(member);
    const res = await member.post('/assets/delete', { ids: [a.id, b.id] }).expect(200);
    expect([...res.body.deleted].sort()).toEqual([a.id, b.id].sort());
    expect(await timelineIds(member)).toEqual([]);
    expect(await audit(member, a.id, 'asset.delete')).toEqual([{ actorId: member.ctx.userId }]);
    expect((await assetRow(member, b.id))?.deletedBy).toBe(member.ctx.userId);
  });

  it("a member cannot delete another member's family asset; nothing is deleted", async () => {
    const fam = newFamily();
    const member = await fam.person();
    const other = await fam.person();
    const own = await seed(member);
    const others = await seed(other);
    const res = await member.post('/assets/delete', { ids: [own.id, others.id] }).expect(403);
    expect(res.body).toEqual({ code: 'FORBIDDEN', params: { id: others.id } });
    expect((await assetRow(member, own.id))?.deletedAt).toBeNull();
  });

  it("an admin deletes a member's family asset", async () => {
    const fam = newFamily();
    const admin = await fam.person('admin');
    const member = await fam.person();
    const x = await seed(member);
    await admin.post('/assets/delete', { ids: [x.id] }).expect(200);
    expect((await assetRow(member, x.id))?.deletedBy).toBe(admin.ctx.userId);
  });

  it("another member's private asset and another family's are NOT_FOUND", async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const member = await fam.person();
    const secret = await seed(member, { visibility: 'private' });
    const stranger = await newFamily().person();
    const foreign = await seed(stranger);
    for (const id of [secret.id, foreign.id]) {
      const res = await owner.post('/assets/delete', { ids: [id] }).expect(404);
      expect(res.body).toEqual({ code: 'NOT_FOUND', params: { id } });
    }
  });

  it('a viewer cannot delete', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const viewer = await fam.person('viewer');
    const x = await seed(member);
    await viewer.post('/assets/delete', { ids: [x.id] }).expect(403);
  });

  it('ids are validated', async () => {
    const member = await newFamily().person();
    const many = Array.from({ length: 501 }, () => randomUUID());
    for (const ids of [[], many, ['nope'], 'x']) {
      const res = await member.post('/assets/delete', { ids }).expect(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'ids' } });
    }
    await member.post('/assets/restore', { ids: [] }).expect(400);
  });

  it('lists a trashed document and restores it', async () => {
    const member = await newFamily().person();
    const doc = await seed(member, { kind: 'document', mime: 'application/pdf' });
    await member.post('/assets/delete', { ids: [doc.id] }).expect(200);
    const page = (await member.get('/trash').expect(200)).body.items as {
      id: string;
      kind: string;
    }[];
    expect(page.map((i) => [i.id, i.kind])).toEqual([[doc.id, 'document']]);
    await member.post('/assets/restore', { ids: [doc.id] }).expect(200);
    expect(await trashIds(member)).toEqual([]);
  });

  it('restore brings an asset back where it was', async () => {
    const member = await newFamily().person();
    const older = await seed(member, { takenAtLocal: '2020-01-01T10:00:00' });
    const x = await seed(member, { takenAtLocal: '2021-01-01T10:00:00' });
    const newer = await seed(member, { takenAtLocal: '2022-01-01T10:00:00' });
    await member.post('/assets/delete', { ids: [x.id] }).expect(200);
    const res = await member.post('/assets/restore', { ids: [x.id] }).expect(200);
    expect(res.body).toEqual({ restored: [x.id], alreadyLive: [] });
    expect(await timelineIds(member)).toEqual([newer.id, x.id, older.id]);
    expect(await assetRow(member, x.id)).toEqual({ deletedAt: null, deletedBy: null });
    expect(await audit(member, x.id, 'asset.restore')).toHaveLength(1);
  });

  it('restore of an asset not in the trash is NOT_FOUND', async () => {
    const member = await newFamily().person();
    const live = await seed(member);
    await member.post('/assets/restore', { ids: [live.id] }).expect(404);
  });

  it('restore when a live copy exists drops the trashed one', async () => {
    const member = await newFamily().person();
    const x = await seed(member, { deleted: true });
    const live = await seed(member, { blobId: x.blobId });
    const res = await member.post('/assets/restore', { ids: [x.id] }).expect(200);
    expect(res.body).toEqual({ restored: [], alreadyLive: [x.id] });
    expect(await assetRow(member, x.id)).toBeUndefined();
    expect(await timelineIds(member)).toEqual([live.id]);
    const tomb = await app
      .get(FamilyDb)
      .run(member.ctx, (trx) =>
        trx.selectFrom('tombstone').select('entityId').where('entityId', '=', x.id).execute(),
      );
    expect(tomb).toHaveLength(1);
  });

  it('restore of a turned photo drops it when its uploaded file is live again', async () => {
    const member = await newFamily().person();
    const x = await seed(member, { deleted: true });
    await withCopy(app, member.ctx, x.id);
    const live = await seed(member, { blobId: x.blobId });
    const res = await member.post('/assets/restore', { ids: [x.id] }).expect(200);
    expect(res.body).toEqual({ restored: [], alreadyLive: [x.id] });
    expect(await timelineIds(member)).toEqual([live.id]);
  });

  it('restore of a photo drops it when it is live and turned', async () => {
    const member = await newFamily().person();
    const x = await seed(member, { deleted: true });
    const live = await seed(member, { blobId: x.blobId });
    await withCopy(app, member.ctx, live.id);
    const res = await member.post('/assets/restore', { ids: [x.id] }).expect(200);
    expect(res.body).toEqual({ restored: [], alreadyLive: [x.id] });
  });

  it('canDelete follows ownership and role', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const admin = await fam.person('admin');
    const viewer = await fam.person('viewer');
    const own = await seed(member);
    const others = await seed(admin);
    const can = async (who: Person, id: string) => {
      const item = (
        (await who.get('/timeline').expect(200)).body.items as {
          id: string;
          canDelete: boolean;
        }[]
      ).find((i) => i.id === id);
      const details = (await who.get(`/assets/${id}/details`).expect(200)).body.canDelete;
      expect(item?.canDelete).toBe(details);
      return details as boolean;
    };
    expect(await can(member, own.id)).toBe(true);
    expect(await can(member, others.id)).toBe(false);
    expect(await can(admin, own.id)).toBe(true);
    expect(await can(viewer, own.id)).toBe(false);
  });

  it('visibility and canChangeVisibility: only the owner may change it, whatever the role', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const admin = await fam.person('admin');
    const secret = await seed(member, { visibility: 'private' });
    const shared = await seed(member);
    const of = async (who: Person, id: string) => {
      const item = (
        (await who.get('/timeline').expect(200)).body.items as {
          id: string;
          visibility: string;
          canChangeVisibility: boolean;
        }[]
      ).find((i) => i.id === id);
      const details = (await who.get(`/assets/${id}/details`).expect(200)).body;
      expect({ visibility: item?.visibility, can: item?.canChangeVisibility }).toEqual({
        visibility: details.visibility,
        can: details.canChangeVisibility,
      });
      return { visibility: details.visibility, can: details.canChangeVisibility };
    };
    expect(await of(member, secret.id)).toEqual({ visibility: 'private', can: true });
    expect(await of(member, shared.id)).toEqual({ visibility: 'family', can: true });
    expect(await of(admin, shared.id)).toEqual({ visibility: 'family', can: false });
  });
});

const trashIds = async (who: Person, query = '') =>
  ((await who.get(`/trash${query}`).expect(200)).body.items as { id: string }[]).map((i) => i.id);

describe('the trash', () => {
  it("trash lists own deleted assets; admins also see others' family ones; nobody sees others' private ones", async () => {
    const fam = newFamily();
    const member = await fam.person();
    const other = await fam.person();
    const admin = await fam.person('admin');
    const mine = await seed(member, { deleted: true });
    const theirs = await seed(other, { deleted: true });
    const theirSecret = await seed(other, { deleted: true, visibility: 'private' });
    await seed(member);
    expect(await trashIds(member)).toEqual([mine.id]);
    expect((await trashIds(other)).sort()).toEqual([theirs.id, theirSecret.id].sort());
    expect((await trashIds(admin)).sort()).toEqual([mine.id, theirs.id].sort());
  });

  it('trash items carry deletedAt, expiresAt 30 days later and deletedBy', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const x = await seed(member);
    await member.post('/assets/delete', { ids: [x.id] }).expect(200);
    const [item] = (await member.get('/trash').expect(200)).body.items;
    expect(item).toMatchObject({
      id: x.id,
      kind: 'photo',
      deletedBy: { name: expect.any(String) },
      visibility: 'family',
      canChangeVisibility: false,
    });
    expect(Date.parse(item.expiresAt) - Date.parse(item.deletedAt)).toBe(30 * 24 * 3600 * 1000);
  });

  it('trash pages by deletion time without repeats', async () => {
    const member = await newFamily().person();
    const at = new Date();
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await seed(member, { deleted: at })).id);
    const first = (await member.get('/trash?limit=2').expect(200)).body;
    const second = (await member.get(`/trash?limit=2&cursor=${first.nextCursor}`).expect(200)).body;
    const seen = [...first.items, ...second.items].map((i: { id: string }) => i.id);
    expect(seen.sort()).toEqual(ids.sort());
    expect(second.nextCursor).toBeNull();
    await member.get('/trash?cursor=nope').expect(400);
  });

  it('a member cannot delete forever or empty', async () => {
    const member = await newFamily().person();
    const x = await seed(member, { deleted: true });
    await member.post('/trash/purge', { ids: [x.id] }).expect(403);
    await member.post('/trash/empty').expect(403);
  });

  it('empty reaches only what the admin sees', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const member = await fam.person();
    await seed(member, { deleted: true });
    const secret = await seed(member, { deleted: true, visibility: 'private' });
    await seed(owner, { deleted: true });
    const visible = (await trashIds(owner)).length;
    const res = await owner.post('/trash/empty').expect(200);
    expect(res.body).toEqual({ purged: visible });
    expect(await trashIds(owner)).toEqual([]);
    expect(await trashIds(member)).toEqual([secret.id]);
  });

  it('purge with an id outside the trash is NOT_FOUND and purges nothing', async () => {
    const owner = await newFamily().person('owner');
    const trashed = await seed(owner, { deleted: true });
    const live = await seed(owner);
    const res = await owner.post('/trash/purge', { ids: [trashed.id, live.id] }).expect(404);
    expect(res.body).toEqual({ code: 'NOT_FOUND', params: { id: live.id } });
    expect(await trashIds(owner)).toEqual([trashed.id]);
    expect((await owner.post('/trash/purge', { ids: [trashed.id] }).expect(200)).body).toEqual({
      purged: [trashed.id],
    });
    expect(await trashIds(owner)).toEqual([]);
  });

  it('purging the last asset of a blob drops its page text', async () => {
    const owner = await newFamily().person('owner');
    const x = await seed(owner, { deleted: true });
    const pages = () =>
      app
        .get(FamilyDb)
        .run(owner.ctx, (trx) =>
          sql<{ n: string }>`select count(*) as n from blob_page_text where blob_id = ${x.blobId}`
            .execute(trx)
            .then((r) => Number(r.rows[0]!.n)),
        );
    await app.get(FamilyDb).run(owner.ctx, (trx) =>
      sql`insert into blob_page_text (blob_id, family_id, page, text, source) values
        (${x.blobId}, ${owner.ctx.familyId}, 1, 'one', 'layer'),
        (${x.blobId}, ${owner.ctx.familyId}, 2, 'two', 'ocr')`.execute(trx),
    );
    expect(await pages()).toBe(2);
    await owner.post('/trash/purge', { ids: [x.id] }).expect(200);
    expect(await pages()).toBe(0);
  });

  it('a trashed asset keeps its thumbnail for whoever sees it in the trash', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const other = await fam.person();
    const x = await seed(member, { deleted: true });
    await app.get(FamilyDb).run(member.ctx, (trx) =>
      trx
        .insertInto('blobDerivative')
        .values({
          familyId: member.ctx.familyId,
          blobId: x.blobId,
          kind: 'thumb_256',
          storageKey: `test/${randomUUID()}`,
          mime: 'image/webp',
          size: 1,
          width: 1,
          height: 1,
        })
        .execute(),
    );
    await member.get(`/assets/${x.id}/thumb`).expect(302);
    await other.get(`/assets/${x.id}/thumb`).expect(404);
    await member.get(`/assets/${x.id}/preview`).expect(404);
  });
});

it('an item in the trash tells the version of its picture (A8c)', async () => {
  const member = await newFamily().person();
  const x = await seed(member, { deleted: true });
  await withCopy(app, member.ctx, x.id);
  const { items } = (await member.get('/trash').expect(200)).body;
  expect(items).toMatchObject([{ id: x.id, pictureVersion: 1 }]);
});
