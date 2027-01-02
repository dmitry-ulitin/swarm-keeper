import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, documentKit, startDocumentsApp } from '../documents/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, asViewer, seed, document } = documentKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startDocumentsApp());
});
afterAll(() => app.close());

interface Links {
  name: string;
  ids: string[];
}
interface Changed {
  added: Links[];
  removed: Links[];
}

const change = (who: Person, ids: string[], body: { add?: unknown; remove?: unknown }) =>
  who.post('/assets/tags', { ids, ...body });
const changed = async (...args: Parameters<typeof change>) =>
  (await change(...args).expect(200)).body as Changed;
const tagsOf = async (who: Person, id: string) =>
  (await who.get(`/assets/${id}/details`).expect(200)).body.tags as string[];
const listed = async (who: Person) => (await who.get('/tags').expect(200)).body.tags as unknown[];
const counted = async (who: Person, ids: string[]) =>
  (await who.post('/assets/tags/counts', { ids }).expect(200)).body.tags as unknown[];

/** Each photo's tags, changed just now, and events about a change, of the family's record. */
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
      .select(['actorId', 'params'])
      .where('targetId', '=', id)
      .where('action', '=', 'asset.update')
      .execute(),
  }));

async function tagged(who: Person, names: string[], options: Parameters<typeof seed>[1] = {}) {
  const { id } = await seed(who, options);
  if (names.length > 0) await change(who, [id], { add: names }).expect(200);
  return id;
}

const refusal = (code: string, params: object) => ({ code, params });

describe('POST /assets/tags', () => {
  it('adds and removes in one request, on photos and videos, and says what changed for whom', async () => {
    const me = await newFamily().person();
    const a = await tagged(me, ['Дача']);
    const b = await tagged(me, ['дача', 'Волга'], { kind: 'video' });
    const c = await tagged(me, []);
    expect(await changed(me, [a, b, c], { add: [' Лето '], remove: ['ДАЧА'] })).toEqual({
      added: [{ name: 'Лето', ids: [a, b, c] }],
      removed: [
        { name: 'Дача', ids: [a] },
        { name: 'дача', ids: [b] },
      ],
    });
    expect(await tagsOf(me, a)).toEqual(['Лето']);
    expect(await tagsOf(me, b)).toEqual(['Волга', 'Лето']);
    expect(await tagsOf(me, c)).toEqual(['Лето']);
  });

  it('leaves a tag that is there already its spelling', async () => {
    const me = await newFamily().person();
    const [a, b] = [await tagged(me, ['Дача']), await tagged(me, [])];
    expect(await changed(me, [a, b], { add: ['дача'] })).toEqual({
      added: [{ name: 'дача', ids: [b] }],
      removed: [],
    });
    expect(await tagsOf(me, a)).toEqual(['Дача']);
  });

  it('answers enough to put every photo back as it was', async () => {
    const me = await newFamily().person();
    const before = [['Дача', 'Лето'], ['дача'], ['Море', 'Лето'], []];
    const ids: string[] = [];
    for (const names of before) ids.push(await tagged(me, names));
    const done = await changed(me, ids, { add: ['Лето', 'Море'], remove: ['дача'] });
    for (const { name, ids: some } of done.added) await changed(me, some, { remove: [name] });
    for (const { name, ids: some } of done.removed) await changed(me, some, { add: [name] });
    for (const [i, names] of before.entries()) {
      expect(await tagsOf(me, ids[i]!)).toEqual(names.toSorted((x, y) => x.localeCompare(y)));
    }
  });

  it('leaves a trace on the photos that changed, without the tags, and none on others', async () => {
    const me = await newFamily().person();
    const [a, b] = [await tagged(me, []), await tagged(me, ['Лето'])];
    const [beforeA, beforeB] = [await trace(me, a), await trace(me, b)];
    await changed(me, [a, b], { add: ['Лето'] });
    const after = await trace(me, a);
    expect(after.updatedAt).toBeGreaterThan(beforeA.updatedAt);
    expect(after.events).toEqual([{ actorId: me.ctx.userId, params: { fields: ['tags'] } }]);
    expect(await trace(me, b)).toEqual(beforeB);
    expect(await changed(me, [a, b], { add: ['ЛЕТО'], remove: ['зима'] })).toEqual({
      added: [],
      removed: [],
    });
    expect(await trace(me, a)).toEqual(after);
  });

  it('takes 20 tags on a photo; one more changes nothing anywhere', async () => {
    const me = await newFamily().person();
    const names = Array.from({ length: 20 }, (_, i) => `t${String(i).padStart(2, '0')}`);
    const [full, empty] = [await tagged(me, names), await tagged(me, [])];
    expect((await change(me, [empty, full], { add: ['x'] }).expect(409)).body).toEqual(
      refusal('TOO_MANY_TAGS', { id: full }),
    );
    expect(await tagsOf(me, empty)).toEqual([]);
    await change(me, [empty, full], { add: ['x'], remove: ['T00'] }).expect(200);
    expect(await tagsOf(me, full)).toEqual([...names.slice(1), 'x']);
  });

  it('refuses all for one the caller does not see, in the trash, or a document', async () => {
    const family = newFamily();
    const [me, other] = [await family.person('admin'), await family.person()];
    const mine = await tagged(me, []);
    const refused = [
      await seed(other, { visibility: 'private' }),
      await seed(me, { deleted: true }),
      await document(me),
      await seed(await newFamily().person()),
      { id: randomUUID() },
    ];
    for (const { id } of refused) {
      expect((await change(me, [mine, id], { add: ['Лето'] }).expect(404)).body).toEqual(
        refusal('NOT_FOUND', { id }),
      );
    }
    expect(await tagsOf(me, mine)).toEqual([]);
  });

  it('lets whoever uploads tag a family photo, and not a viewer', async () => {
    const family = newFamily();
    const id = await tagged(await family.person(), []);
    for (const role of ['owner', 'admin', 'member']) {
      await change(await family.person(role), [id], { add: [role] }).expect(200);
    }
    const viewer = await family.person('viewer');
    expect((await change(viewer, [id], { add: ['x'] }).expect(403)).body).toEqual(
      refusal('FORBIDDEN', { id }),
    );
    expect(await tagsOf(viewer, id)).toEqual(['admin', 'member', 'owner']);
  });

  it('lets a viewer tag what they brought before (A17)', async () => {
    const me = await newFamily().person();
    const ids = [await tagged(me, []), await tagged(me, [], { visibility: 'private' })];
    await asViewer(me);
    await change(me, ids, { add: ['дача'] }).expect(200);
  });

  it('refuses a malformed request', async () => {
    const me = await newFamily().person();
    const id = await tagged(me, []);
    const field = async (ids: string[], body: object) =>
      (await change(me, ids, body).expect(400)).body.params.field as string;
    const many = Array.from({ length: 501 }, () => randomUUID());
    expect(await field(many, { add: ['x'] })).toBe('ids');
    await change(me, many.slice(1), { add: ['x'] }).expect(404);
    expect(await field([id], {})).toBe('add');
    expect(await field([id], { add: [], remove: [] })).toBe('add');
    expect(await field([id], { add: Array.from({ length: 21 }, (_, i) => `t${i}`) })).toBe('add');
    expect(await field([id], { add: ['x'], remove: 'x' })).toBe('remove');
    expect(await field([id], { add: ['Дача'], remove: ['дача'] })).toBe('remove');
    expect(await field([id], { add: ['a\u0000b'] })).toBe('add');
    expect(await field([id], { add: ['x'.repeat(101)] })).toBe('add');
  });

  it('keeps both tags when two members add them at once', async () => {
    const family = newFamily();
    const [a, b] = [await family.person(), await family.person()];
    const ids = [await tagged(a, []), await tagged(a, [])];
    await Promise.all([
      changed(a, ids, { add: ['Дача', 'Волга'] }),
      changed(b, ids.toReversed(), { add: ['Волга', 'Лето'] }),
    ]);
    for (const id of ids) expect(await tagsOf(a, id)).toEqual(['Волга', 'Дача', 'Лето']);
  });

  it('keeps one tag for names only the database folds together', async () => {
    const me = await newFamily().person();
    const id = await tagged(me, []);
    expect(await changed(me, [id], { add: ['İstanbul', 'istanbul'] })).toEqual({
      added: [{ name: 'İstanbul', ids: [id] }],
      removed: [],
    });
    expect(await tagsOf(me, id)).toEqual(['İstanbul']);
  });
});

describe('the tags in use', () => {
  it('are counted over the photos asked about, those the caller sees', async () => {
    const family = newFamily();
    const [me, other] = [await family.person(), await family.person()];
    const a = await tagged(me, ['Дача', 'Лето']);
    const b = await tagged(me, ['Лето']);
    const hidden = await tagged(other, ['Лето', 'Тайна'], { visibility: 'private' });
    await tagged(me, ['Зима']);
    expect(await counted(me, [a, b, hidden, randomUUID()])).toEqual([
      { name: 'Лето', count: 2 },
      { name: 'Дача', count: 1 },
    ]);
  });

  it('are listed with photos and videos together, and documents apart', async () => {
    const family = newFamily();
    const me = await family.person();
    await tagged(me, ['Лето', 'Дача']);
    await tagged(me, ['Лето'], { kind: 'video' });
    const gone = await tagged(me, ['Лето', 'Зима']);
    await me.post('/assets/delete', { ids: [gone] }).expect(200);
    const paper = await document(me);
    await me.patch(`/documents/${paper.id}`, { tagNames: ['Лето', 'Паспорт'] }).expect(200);
    const all = [
      { name: 'Лето', photos: 2, documents: 1 },
      { name: 'Дача', photos: 1, documents: 0 },
      { name: 'Паспорт', photos: 0, documents: 1 },
    ];
    expect(await listed(me)).toEqual(all);
    expect(await listed(await family.person('viewer'))).toEqual(all);
    expect(await listed(await newFamily().person())).toEqual([]);
  });

  it('tell nobody of a tag that only a private photo of someone else has', async () => {
    const family = newFamily();
    const [me, other] = [await family.person('owner'), await family.person()];
    const id = await tagged(other, ['Онколог'], { visibility: 'private' });
    expect(await listed(other)).toEqual([{ name: 'Онколог', photos: 1, documents: 0 }]);
    expect(await listed(me)).toEqual([]);
    expect(await counted(me, [id])).toEqual([]);
    expect((await me.post('/tags/rename', { from: 'онколог', to: 'x' }).expect(404)).body).toEqual(
      refusal('TAG_NOT_FOUND', {}),
    );
    // The spelling is the caller's own, never one heard from a hidden photo.
    const mine = await tagged(me, ['ОНКОЛОГ']);
    expect(await tagsOf(me, mine)).toEqual(['ОНКОЛОГ']);
    expect(await listed(me)).toEqual([{ name: 'ОНКОЛОГ', photos: 1, documents: 0 }]);
  });
});

describe('POST /tags/rename', () => {
  it('renames and merges over photos and documents the caller sees', async () => {
    const family = newFamily();
    const [me, other] = [await family.person(), await family.person()];
    const photo = await tagged(other, ['дача', 'Огород']);
    const hidden = await tagged(other, ['дача'], { visibility: 'private' });
    const paper = await document(me);
    await me.patch(`/documents/${paper.id}`, { tagNames: ['Дача'] }).expect(200);
    expect(
      (await me.post('/tags/rename', { from: 'ДАЧА', to: 'Огород' }).expect(200)).body,
    ).toEqual({ name: 'Огород', photos: 1, documents: 1 });
    expect(await tagsOf(me, photo)).toEqual(['Огород']);
    expect((await me.get(`/documents/${paper.id}`).expect(200)).body.tags).toEqual(['Огород']);
    expect(await tagsOf(other, hidden)).toEqual(['дача']);
  });

  it('is refused to a viewer', async () => {
    const family = newFamily();
    await tagged(await family.person(), ['Дача']);
    const viewer = await family.person('viewer');
    await viewer.post('/tags/rename', { from: 'Дача', to: 'Огород' }).expect(403);
  });

  it('keeps to documents when asked by the older route', async () => {
    const me = await newFamily().person();
    const photo = await tagged(me, ['Дача']);
    const paper = await document(me);
    await me.patch(`/documents/${paper.id}`, { tagNames: ['Дача'] }).expect(200);
    expect(
      (await me.post('/documents/tags/rename', { from: 'Дача', to: 'Огород' }).expect(200)).body,
    ).toEqual({ name: 'Огород', count: 1 });
    expect(await tagsOf(me, photo)).toEqual(['Дача']);
  });
});

it('a photo made a document takes its tags along, and back', async () => {
  const me = await newFamily().person();
  const id = await tagged(me, ['Дача']);
  await me.post('/assets/kind', { ids: [id], kind: 'document' }).expect(200);
  expect((await me.get(`/documents/${id}`).expect(200)).body.tags).toEqual(['Дача']);
  expect(await listed(me)).toEqual([{ name: 'Дача', photos: 0, documents: 1 }]);
  await me.patch(`/documents/${id}`, { tagNames: ['Дача', 'План'] }).expect(200);
  await me.post('/assets/kind', { ids: [id], kind: 'photo' }).expect(200);
  expect(await tagsOf(me, id)).toEqual(['Дача', 'План']);
});
