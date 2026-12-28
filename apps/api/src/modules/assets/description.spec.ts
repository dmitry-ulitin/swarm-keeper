import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { type Person, peopleKit } from './people.testing.js';
import { startArchiveApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const write = (who: Person, id: string, description: unknown) =>
  who.patch(`/assets/${id}`, { description } as object);
const details = async (who: Person, id: string) =>
  (await who.get(`/assets/${id}/details`).expect(200)).body as {
    description: string | null;
    canDescribe: boolean;
  };

/** When the photo last changed, and the events about its description, oldest first. */
const trace = (who: Person, id: string) =>
  app.get(FamilyDb).run(who.ctx, async (trx) => ({
    updatedAt: (
      await trx
        .selectFrom('asset')
        .select('updatedAt')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).updatedAt.getTime(),
    events: await trx
      .selectFrom('auditEvent')
      .select(['actorId', 'targetType', 'params'])
      .where('targetId', '=', id)
      .where('action', '=', 'asset.update')
      .orderBy('id')
      .execute(),
  }));

describe('PATCH /assets/:id', () => {
  it('describes, changes and clears; the answer is the details', async () => {
    const me = await newFamily().person();
    for (const kind of ['photo', 'video'] as const) {
      const { id } = await seed(me, { kind });
      const first = await write(me, id, '  Дед чинит лодку\r\nна Волге ').expect(200);
      expect(first.body).toEqual(await details(me, id));
      expect(first.body).toMatchObject({ id, kind, description: 'Дед чинит лодку\nна Волге' });
      expect((await write(me, id, 'Лодка').expect(200)).body.description).toBe('Лодка');
      expect((await write(me, id, ' \n ').expect(200)).body.description).toBeNull();
      await write(me, id, 'Лодка').expect(200);
      expect((await write(me, id, null).expect(200)).body.description).toBeNull();
    }
  });

  it.each(['owner', 'admin', 'member'])('as %s describes another’s family photo', async (role) => {
    const family = newFamily();
    const { id } = await seed(await family.person());
    const who = await family.person(role);
    expect((await write(who, id, 'Лето').expect(200)).body).toMatchObject({
      description: 'Лето',
      canDescribe: true,
    });
  });

  it('a viewer reads it and may not change it', async () => {
    const family = newFamily();
    const owner = await family.person();
    const { id } = await seed(owner);
    await write(owner, id, 'Лето').expect(200);
    const viewer = await family.person('viewer');
    expect((await write(viewer, id, 'Зима').expect(403)).body).toEqual({
      code: 'FORBIDDEN',
      params: { id },
    });
    expect(await details(viewer, id)).toMatchObject({ description: 'Лето', canDescribe: false });
  });

  it('is not found on what the caller does not see, in the trash or on a document', async () => {
    const family = newFamily();
    const [me, other] = [await family.person('admin'), await family.person()];
    const refused = [
      await seed(other, { visibility: 'private' }),
      await seed(me, { deleted: true }),
      await seed(me, { kind: 'document' }),
      await seed(await newFamily().person()),
      { id: randomUUID() },
      { id: 'nonsense' },
    ];
    for (const { id } of refused) {
      expect((await write(me, id, 'Лето').expect(404)).body).toEqual({
        code: 'NOT_FOUND',
        params: { id },
      });
    }
  });

  it('takes 2000 characters and refuses what is not a text', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me);
    await write(me, id, `  ${'я'.repeat(2000)}  `).expect(200);
    for (const body of [
      { description: 'я'.repeat(2001) },
      { description: 5 },
      { description: 'a\u0000b' },
      {},
    ]) {
      expect((await me.patch(`/assets/${id}`, body).expect(400)).body).toEqual({
        code: 'INVALID_REQUEST',
        params: { field: 'description' },
      });
    }
  });

  it('leaves a trace of a change without its words, and none when nothing changed', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me);
    const before = await trace(me, id);
    await write(me, id, 'Лето').expect(200);
    const after = await trace(me, id);
    expect(after.updatedAt).toBeGreaterThan(before.updatedAt);
    expect(after.events).toEqual([
      { actorId: me.ctx.userId, targetType: 'asset', params: { fields: ['description'] } },
    ]);
    await write(me, id, ' Лето ').expect(200);
    expect(await trace(me, id)).toEqual(after);
  });

  it('outlives being a document and the trash', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me);
    await write(me, id, 'Лето').expect(200);
    await me.post('/assets/kind', { ids: [id], kind: 'document' }).expect(200);
    await me.post('/assets/kind', { ids: [id], kind: 'photo' }).expect(200);
    expect((await details(me, id)).description).toBe('Лето');
    await me.post('/assets/delete', { ids: [id] }).expect(200);
    await me.post('/assets/restore', { ids: [id] }).expect(200);
    expect((await details(me, id)).description).toBe('Лето');
  });

  it('stays with the owner who makes the photo private, whoever wrote it', async () => {
    const family = newFamily();
    const [me, other] = [await family.person(), await family.person()];
    const { id } = await seed(me);
    await write(other, id, 'Лето').expect(200);
    await me.post('/assets/visibility', { ids: [id], visibility: 'private' }).expect(200);
    expect(await details(me, id)).toMatchObject({ description: 'Лето', canDescribe: true });
    await other.get(`/assets/${id}/details`).expect(404);
    await write(other, id, 'Зима').expect(404);
  });
});
