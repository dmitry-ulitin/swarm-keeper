import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { JobsService } from '../jobs/index.js';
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
      await purgeAssets(trx, member.ctx.familyId, null, [gone.id], app.get(JobsService));
    });
    expect(await rows(member, gone.id)).toEqual([]);

    await db.deleteFrom('user').where('id', '=', viewer.ctx.userId).execute();
    expect(await marked(member, kept.id)).toEqual([member.ctx.userId]);
  });
});

interface Listed {
  id: string;
  kind: string;
  sortAt: string;
  favorite: boolean;
}

const list = async (who: Person, query = '') =>
  (await who.get(`/timeline${query}`).expect(200)).body.items as Listed[];
const listed = async (who: Person, query = '?favorite=true') =>
  (await list(who, query)).map((item) => item.id);
/** `YYYY-MM photos+videos` of every month of the summary. */
const counted = async (who: Person, query = '?favorite=true') =>
  (
    (await who.get(`/timeline/summary${query}`).expect(200)).body.months as {
      month: string;
      photos: number;
      videos: number;
    }[]
  ).map(({ month, photos, videos }) => `${month} ${photos}+${videos}`);

describe('favorites in the timeline', () => {
  it('items and details say what is the caller’s own favorite', async () => {
    const family = newFamily();
    const [one, two] = [await family.person(), await family.person()];
    const [a, b] = [
      await seed(one, { takenAtLocal: '2024-02-02 10:00:00' }),
      await seed(one, { takenAtLocal: '2024-02-01 10:00:00' }),
    ];
    await mark(one, [a.id]).expect(200);
    await mark(two, [b.id]).expect(200);
    const stars = async (who: Person) => (await list(who)).map((item) => item.favorite);
    expect(await stars(one)).toEqual([true, false]);
    expect(await stars(two)).toEqual([false, true]);
    for (const path of [`/assets/${a.id}`, `/assets/${a.id}/details`]) {
      expect((await one.get(path).expect(200)).body.favorite).toBe(true);
      expect((await two.get(path).expect(200)).body.favorite).toBe(false);
    }
    await mark(one, [a.id], false).expect(200);
    expect(await stars(one)).toEqual([false, false]);
  });

  it('favorite=true leaves only them, in pages and counts, with the other conditions too', async () => {
    const family = newFamily();
    const [me, other] = [await family.person(), await family.person()];
    const at = (month: string) => ({ takenAtLocal: `${month}-10 10:00:00` });
    const mine = await seed(me, { ...at('2024-03'), visibility: 'private' });
    const clip = await seed(me, { ...at('2024-02'), kind: 'video' });
    const theirs = await seed(other, at('2024-01'));
    await seed(me, at('2024-03'));
    await mark(me, [mine.id, clip.id, theirs.id]).expect(200);
    await mark(other, [clip.id]).expect(200);

    expect(await listed(me)).toEqual([mine.id, clip.id, theirs.id]);
    expect(await counted(me)).toEqual(['2024-03 1+0', '2024-02 0+1', '2024-01 1+0']);
    expect(await listed(other)).toEqual([clip.id]);
    expect(await counted(other)).toEqual(['2024-02 0+1']);
    for (const [query, ids] of [
      ['owner=me', [mine.id, clip.id]],
      ['visibility=private', [mine.id]],
      ['kind=video', [clip.id]],
      ['uploadedAfter=2100-01-01T00:00:00Z', []],
    ] as const) {
      expect(await listed(me, `?favorite=true&${query}`)).toEqual(ids);
      expect(await counted(me, `?favorite=true&${query}`)).toHaveLength(ids.length);
    }
    expect(await listed(me, '?favorite=true&month=2024-03')).toEqual([mine.id]);
  });

  it('a photo its owner hides leaves another’s favorites, and comes back starred', async () => {
    const family = newFamily();
    const [owner, viewer] = [await family.person(), await family.person('viewer')];
    const { id } = await seed(owner, { takenAtLocal: '2024-02-02 10:00:00' });
    await seed(owner, { takenAtLocal: '2024-02-03 10:00:00' });
    await mark(viewer, [id]).expect(200);
    const show = (visibility: string) =>
      owner.post('/assets/visibility', { ids: [id], visibility }).expect(200);
    await show('private');
    expect([await listed(viewer), await counted(viewer)]).toEqual([[], []]);
    await mark(viewer, [id], false).expect(404);
    await show('family');
    expect([await listed(viewer), await counted(viewer)]).toEqual([[id], ['2024-02 1+0']]);
  });

  it('comes back starred from the trash and from the documents, and has no star there', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me);
    await mark(me, [id]).expect(200);
    await me.post('/assets/delete', { ids: [id] }).expect(200);
    expect([await listed(me), await counted(me)]).toEqual([[], []]);
    const [binned] = (await me.get('/trash').expect(200)).body.items as Listed[];
    expect(binned).toMatchObject({ id, favorite: false });
    await me.post('/assets/restore', { ids: [id] }).expect(200);
    expect(await listed(me)).toEqual([id]);

    await me.post('/assets/kind', { ids: [id], kind: 'document' }).expect(200);
    expect([await listed(me), await counted(me)]).toEqual([[], []]);
    await me.post('/assets/kind', { ids: [id], kind: 'photo' }).expect(200);
    expect(await listed(me)).toEqual([id]);
  });

  it('neighbours follow favorites, also from a photo that is not one', async () => {
    const family = newFamily();
    const [me, other] = [await family.person(), await family.person()];
    const made: string[] = [];
    for (const year of [2024, 2023, 2022, 2021]) {
      made.push((await seed(me, { takenAtLocal: `${year}-01-01 10:00:00` })).id);
    }
    const [first, second, third, last] = made as [string, string, string, string];
    await mark(me, [first, last]).expect(200);
    await mark(other, [second]).expect(200);
    const of = async (id: string) =>
      (await me.get(`/assets/${id}/neighbors?favorite=true`).expect(200)).body;
    expect(await of(first)).toEqual({ previous: null, next: last });
    expect(await of(third)).toEqual({ previous: first, next: last });
  });
});
