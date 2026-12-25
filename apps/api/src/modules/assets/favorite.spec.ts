import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { type Person, peopleKit } from './people.testing.js';
import { startArchiveApp } from './testing.js';
import { purgeAssets } from './trash/purge.service.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const mark = (who: Person, ids: unknown, favorite: unknown = true) =>
  who.post('/assets/favorite', { ids, favorite } as object);

/** Every member's rows about one photo, oldest change first. */
const rows = (who: Person, id: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('favorite')
        .select(['userId', 'marked', 'updatedAt'])
        .where('assetId', '=', id)
        .orderBy('updatedAt')
        .execute(),
    );
const marked = async (who: Person, id: string) =>
  (await rows(who, id)).filter((row) => row.marked).map((row) => row.userId);

describe('POST /assets/favorite', () => {
  it('marks and takes off; changed names only what changed', async () => {
    const member = await newFamily().person();
    const [a, b, c] = [await seed(member), await seed(member), await seed(member)];

    expect((await mark(member, [a.id, b.id]).expect(200)).body).toEqual({ changed: [a.id, b.id] });
    expect((await mark(member, [a.id, b.id]).expect(200)).body).toEqual({ changed: [] });
    expect((await mark(member, [a.id, b.id], false).expect(200)).body).toEqual({
      changed: [a.id, b.id],
    });
    expect((await mark(member, [b.id, a.id]).expect(200)).body).toEqual({ changed: [b.id, a.id] });
    expect((await mark(member, [c.id], false).expect(200)).body).toEqual({ changed: [] });
    expect(await rows(member, c.id)).toEqual([]);
  });

  it.each(['owner', 'admin', 'member', 'viewer'])('as %s marks what it sees', async (role) => {
    const family = newFamily();
    const photo = await seed(await family.person());
    const who = await family.person(role);
    expect((await mark(who, [photo.id]).expect(200)).body).toEqual({ changed: [photo.id] });
    expect(await marked(who, photo.id)).toEqual([who.ctx.userId]);
  });

  it('keeps two members’ stars on one photo apart', async () => {
    const family = newFamily();
    const [one, two] = [await family.person(), await family.person()];
    const photo = await seed(one);
    await mark(one, [photo.id]).expect(200);
    expect((await mark(two, [photo.id]).expect(200)).body).toEqual({ changed: [photo.id] });
    await mark(one, [photo.id], false).expect(200);
    expect(await marked(one, photo.id)).toEqual([two.ctx.userId]);
  });

  it('refuses all when one id is unseen, deleted, a document or another family’s', async () => {
    const family = newFamily();
    const [member, other] = [await family.person(), await family.person()];
    const seen = await seed(member);
    const refused = [
      await seed(other, { visibility: 'private' }),
      await seed(member, { deleted: true }),
      await seed(member, { kind: 'document' }),
      await seed(await newFamily().person()),
      { id: randomUUID() },
    ];
    for (const { id } of refused) {
      expect((await mark(member, [seen.id, id]).expect(404)).body).toEqual({
        code: 'NOT_FOUND',
        params: { id },
      });
    }
    expect(await rows(member, seen.id)).toEqual([]);
  });

  it('takes 500 ids and refuses 501, none, and a favorite that is not a boolean', async () => {
    const member = await newFamily().person();
    const { id } = await seed(member);
    const many = Array.from({ length: 501 }, () => randomUUID());
    // 500 are let through to the check of what the caller sees.
    await mark(member, many.slice(1)).expect(404);
    for (const ids of [many, [], undefined, ['x']]) {
      expect((await mark(member, ids).expect(400)).body).toEqual({
        code: 'INVALID_REQUEST',
        params: { field: 'ids' },
      });
    }
    for (const favorite of ['true', 1, null, undefined]) {
      const answer = await member.post('/assets/favorite', { ids: [id], favorite }).expect(400);
      expect(answer.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'favorite' } });
    }
  });

  it('writes no audit event and leaves the asset’s updated_at alone', async () => {
    const member = await newFamily().person();
    const { id } = await seed(member);
    const look = () =>
      app.get(FamilyDb).run(member.ctx, async (trx) => ({
        asset: await trx
          .selectFrom('asset')
          .select('updatedAt')
          .where('id', '=', id)
          .executeTakeFirst(),
        events: await trx
          .selectFrom('auditEvent')
          .select('action')
          .where('targetId', '=', id)
          .execute(),
      }));
    const before = await look();
    await mark(member, [id]).expect(200);
    await mark(member, [id], false).expect(200);
    expect(await look()).toEqual(before);
  });

  it('taking off keeps the row, marked false, with a newer updated_at', async () => {
    const member = await newFamily().person();
    const { id } = await seed(member);
    await mark(member, [id]).expect(200);
    const [on] = await rows(member, id);
    await mark(member, [id], false).expect(200);
    const [off, ...rest] = await rows(member, id);
    expect(rest).toEqual([]);
    expect(off!.marked).toBe(false);
    expect(off!.updatedAt.getTime()).toBeGreaterThan(on!.updatedAt.getTime());
  });

  it('a star goes with a photo deleted forever, and with the account', async () => {
    const family = newFamily();
    const [member, viewer] = [await family.person(), await family.person('viewer')];
    const [gone, kept] = [await seed(member), await seed(member)];
    await mark(viewer, [gone.id, kept.id]).expect(200);
    await mark(member, [kept.id]).expect(200);

    await app.get(FamilyDb).run(member.ctx, async (trx) => {
      await trx
        .updateTable('asset')
        .set({ deletedAt: new Date() })
        .where('id', '=', gone.id)
        .execute();
      await purgeAssets(trx, member.ctx.familyId, null, [gone.id]);
    });
    expect(await rows(member, gone.id)).toEqual([]);

    await db.deleteFrom('user').where('id', '=', viewer.ctx.userId).execute();
    expect(await marked(member, kept.id)).toEqual([member.ctx.userId]);
  });
});
