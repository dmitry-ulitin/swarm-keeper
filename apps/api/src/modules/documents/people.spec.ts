import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { type Person, documentKit, startDocumentsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, document, person } = documentKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startDocumentsApp());
});
afterAll(() => app.close());

const people = async (who: Person) =>
  (
    (await who.get('/people').expect(200)).body as {
      people: { id: string; name: string; documentCount: number }[];
    }
  ).people;
const rows = <T>(
  who: Person,
  fn: (trx: Parameters<Parameters<FamilyDb['run']>[1]>[0]) => Promise<T>,
) => app.get(FamilyDb).run(who.ctx, fn);
const audit = (who: Person, id: string, action: string) =>
  rows(who, (trx) =>
    trx
      .selectFrom('auditEvent')
      .select(['actorId', 'params'])
      .where('targetId', '=', id)
      .where('action', '=', action)
      .execute(),
  );
const notFound = (id: string) => ({ code: 'PERSON_NOT_FOUND', params: { id } });

describe('people', () => {
  it('a member adds and renames people; everyone sees them by name', async () => {
    const f = newFamily();
    const a = await f.person();
    const viewer = await f.person('viewer');
    const zina = await person(a, '  Зинаида  ');
    expect(zina).toMatchObject({ name: 'Зинаида', documentCount: 0 });
    const boris = await person(a, 'Борис');
    expect((await people(viewer)).map((p) => p.name)).toEqual(['Борис', 'Зинаида']);
    expect(await audit(a, zina.id, 'person.create')).toEqual([
      { actorId: a.ctx.userId, params: {} },
    ]);
    const renamed = await a.patch(`/people/${boris.id}`, { name: 'Борис Иванович' }).expect(200);
    expect(renamed.body).toMatchObject({ id: boris.id, name: 'Борис Иванович' });
    expect(await audit(a, boris.id, 'person.rename')).toEqual([
      { actorId: a.ctx.userId, params: { from: 'Борис', to: 'Борис Иванович' } },
    ]);
  });

  it('a viewer cannot add or rename; a member cannot delete', async () => {
    const f = newFamily();
    const a = await f.person();
    const viewer = await f.person('viewer');
    const p = await person(a, 'Anna');
    await viewer.post('/people', { name: 'X' }).expect(403);
    await viewer.patch(`/people/${p.id}`, { name: 'X' }).expect(403);
    await a.del(`/people/${p.id}`).expect(403);
    await a.post('/people', { name: ' ' }).expect(400);
    await a.post('/people', { name: 'x'.repeat(201) }).expect(400);
  });

  it('an admin deletes a person: links go, documents are bumped, a tombstone is written', async () => {
    const f = newFamily();
    const a = await f.person();
    const admin = await f.person('admin');
    const p = await person(a, 'Anna');
    const doc = await document(a);
    await a.patch(`/documents/${doc.id}`, { personIds: [p.id] }).expect(200);
    const before = await rows(a, (trx) =>
      trx
        .selectFrom('asset')
        .select('updatedAt')
        .where('id', '=', doc.id)
        .executeTakeFirstOrThrow(),
    );
    await admin.del(`/people/${p.id}`).expect(204);
    expect(await people(a)).toEqual([]);
    expect((await a.get(`/documents/${doc.id}`).expect(200)).body.people).toEqual([]);
    const after = await rows(a, (trx) =>
      trx
        .selectFrom('asset')
        .select('updatedAt')
        .where('id', '=', doc.id)
        .executeTakeFirstOrThrow(),
    );
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    const tomb = await rows(a, (trx) =>
      trx.selectFrom('tombstone').select('entityType').where('entityId', '=', p.id).execute(),
    );
    expect(tomb).toEqual([{ entityType: 'person' }]);
    expect(await audit(a, p.id, 'person.delete')).toEqual([
      { actorId: admin.ctx.userId, params: {} },
    ]);
  });

  it('counts only documents the caller sees; another family’s person is PERSON_NOT_FOUND', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const p = await person(a, 'Anna');
    const shared = await document(a);
    const secret = await document(a, { visibility: 'private' });
    await a.patch(`/documents/${shared.id}`, { personIds: [p.id] }).expect(200);
    await a.patch(`/documents/${secret.id}`, { personIds: [p.id] }).expect(200);
    expect((await people(a))[0]?.documentCount).toBe(2);
    expect((await people(b))[0]?.documentCount).toBe(1);

    const stranger = await newFamily().person('admin');
    expect((await stranger.patch(`/people/${p.id}`, { name: 'X' }).expect(404)).body).toEqual(
      notFound(p.id),
    );
    expect((await stranger.del(`/people/${p.id}`).expect(404)).body).toEqual(notFound(p.id));
    expect((await stranger.del('/people/not-a-uuid').expect(404)).body).toEqual(
      notFound('not-a-uuid'),
    );
  });
});
