import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { withCopy } from '../assets/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { albumKit } from '../albums/testing.js';
import { sidecars } from './sidecar.js';
import { startExportsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, album, link } = albumKit(() => ({ app, db, auth }));
const { seedPerson, seedFace, joined } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startExportsApp());
});
afterAll(() => app.close());

const read = (who: Person, id: string, kind: 'mine' | 'family' | 'departed' = 'family') =>
  app.get(FamilyDb).run(who.ctx, async (trx) => (await sidecars(trx, who.ctx, kind, [id])).get(id));

async function describeAsset(who: Person, assetId: string, tags: string[], people: string[]) {
  await app.get(FamilyDb).run(who.ctx, async (trx) => {
    const { familyId } = who.ctx;
    for (const name of tags) {
      const tag = await trx
        .insertInto('tag')
        .values({ familyId, name })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx.insertInto('assetTag').values({ familyId, assetId, tagId: tag.id, name }).execute();
    }
    for (const name of people) {
      const person = await trx
        .insertInto('person')
        .values({ familyId, name, createdBy: who.ctx.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('assetPerson')
        .values({ familyId, assetId, personId: person.id })
        .execute();
    }
  });
}

describe('sidecars', () => {
  it('holds the date, place, camera, uploader, albums, tags and people', async () => {
    const me = await newFamily().person();
    const { id, blobId } = await seed(me, {
      name: 'Дача.HEIC',
      takenAtLocal: '2024-05-01 10:20:30.5',
      takenAtOffset: 180,
      createdAt: '2026-01-02T03:04:05Z',
      camera: { make: 'Apple', model: 'iPhone 15', lens: null },
    });
    await app.get(FamilyDb).run(me.ctx, async (trx) => {
      await trx
        .updateTable('photoMeta')
        .set({ latitude: 55.75, longitude: 37.5, altitude: 150 })
        .where('blobId', '=', blobId)
        .execute();
      await trx
        .updateTable('asset')
        .set({
          fileModifiedAt: new Date('2024-05-02T00:00:00Z'),
          description: 'Дед чинит лодку\nна Волге',
        })
        .where('id', '=', id)
        .execute();
    });
    await describeAsset(me, id, ['лето', 'дача'], ['Бабушка']);
    await link(me, (await album(me, { title: 'Trip' })).id, id);
    const { name } = await db
      .selectFrom('user')
      .select('name')
      .where('id', '=', me.ctx.userId)
      .executeTakeFirstOrThrow();

    expect(await read(me, id)).toEqual({
      version: 1,
      originalName: 'Дача.HEIC',
      kind: 'photo',
      takenAt: { local: '2024-05-01T10:20:30.500', offsetMinutes: 180 },
      fileModifiedAt: '2024-05-02T00:00:00.000Z',
      uploadedAt: '2026-01-02T03:04:05.000Z',
      uploadedBy: name,
      visibility: 'family',
      location: { latitude: 55.75, longitude: 37.5, altitude: 150, byHand: false },
      camera: { make: 'Apple', model: 'iPhone 15', lens: null },
      albums: ['Trip'],
      description: 'Дед чинит лодку\nна Волге',
      tags: ['дача', 'лето'],
      people: ['Бабушка'],
      faces: [],
      edits: null,
      document: null,
    });
  });

  it('a place given by hand stands for that of the file, and says so', async () => {
    const me = await newFamily().person();
    const camera = { make: 'Apple', model: 'iPhone 15', lens: null };
    const { id, blobId } = await seed(me, { camera });
    await app.get(FamilyDb).run(me.ctx, async (trx) => {
      await trx
        .updateTable('photoMeta')
        .set({ latitude: 55.75, longitude: 37.5, altitude: 150 })
        .where('blobId', '=', blobId)
        .execute();
      await trx
        .insertInto('assetPlace')
        .values({ assetId: id, familyId: me.ctx.familyId, latitude: 46, longitude: 9.25 })
        .execute();
    });
    expect(await read(me, id)).toMatchObject({
      location: { latitude: 46, longitude: 9.25, altitude: null, byHand: true },
      camera,
    });
  });

  it('a file with no metadata has nulls and empty lists', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me, { visibility: 'private' });
    expect(await read(me, id, 'mine')).toMatchObject({
      takenAt: null,
      fileModifiedAt: null,
      visibility: 'private',
      location: null,
      camera: null,
      albums: [],
      description: null,
      tags: [],
      people: [],
      faces: [],
      document: null,
    });
  });

  it('lists the confirmed faces from left to right, and each name once', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me);
    await describeAsset(me, id, [], ['Дед']);
    const [anna, boris, vera] = await Promise.all(
      ['Аня', 'Боря', 'Вера'].map((name) => seedPerson(me, name)),
    );
    await seedFace(me, id, boris, { x: 0.7, y: 0.1 });
    await seedFace(me, id, anna, { x: 0.1, y: 0.2 });
    await seedFace(me, id, anna, { x: 0.4, y: 0.3 });
    await seedFace(me, id, vera, { state: 'suggested' });
    await seedFace(me, id, vera, { state: 'deleted' });
    const meta = await read(me, id);
    expect(meta?.people).toEqual(['Аня', 'Боря', 'Дед']);
    const size = { w: 0.2, h: 0.25 };
    expect(meta?.faces).toEqual([
      { name: 'Аня', x: 0.1, y: 0.2, ...size },
      { name: 'Аня', x: 0.4, y: 0.3, ...size },
      { name: 'Боря', x: 0.7, y: 0.1, ...size },
    ]);
  });

  it('tells of the uploaded file: its camera, what was done to it, and faces where it has them (A8c)', async () => {
    const me = await newFamily().person();
    const camera = { make: 'Apple', model: 'iPhone 15', lens: null };
    const { id } = await seed(me, { camera });
    await seedFace(me, id, await seedPerson(me, 'Аня'), { x: 0.1, y: 0.25 });
    await seedFace(me, id, await seedPerson(me, 'Боря'), { x: 0.5, y: 0.5 });
    await withCopy(app, me.ctx, id, 90);
    const meta = await read(me, id);
    expect(meta).toMatchObject({ edits: { turn: 90 }, camera });
    // Turned back, the lower of the two is the one farther left.
    const rounded = meta!.faces.map(({ name, ...box }) => [
      name,
      ...[box.x, box.y, box.w, box.h].map((n) => +n.toFixed(6)),
    ]);
    expect(rounded).toEqual([
      ['Аня', 0.25, 0.7, 0.25, 0.2],
      ['Боря', 0.5, 0.3, 0.25, 0.2],
    ]);
  });

  it("a document that was a photo does not show its faces' names", async () => {
    const me = await newFamily().person();
    const { id } = await seed(me, { kind: 'document', title: 'Scan' });
    await seedFace(me, id, await seedPerson(me, 'Аня'));
    expect(await read(me, id)).toMatchObject({ people: [], faces: [] });
  });

  it('a document carries its title and date', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me, { kind: 'document', name: 'p.pdf', title: 'Паспорт' });
    await app
      .get(FamilyDb)
      .run(me.ctx, (trx) =>
        trx
          .updateTable('documentMeta')
          .set({ documentDate: '1985-03-12' })
          .where('assetId', '=', id)
          .execute(),
      );
    expect((await read(me, id))?.document).toEqual({ title: 'Паспорт', date: '1985-03-12' });
  });

  it('a page is described as its document (A8d)', async () => {
    const me = await newFamily().person();
    const front = await seed(me, { name: 'front.jpg', takenAtLocal: '2024-05-01 10:20:30' });
    const { id, pages } = await joined(me, [front, { kind: 'document', title: 'Mine' }], {
      title: 'ID card',
      visibility: 'private',
    });
    await describeAsset(me, id, ['id'], ['Anna']);
    await describeAsset(me, front.id, ['trip'], []);
    await app
      .get(FamilyDb)
      .run(me.ctx, (trx) =>
        trx
          .updateTable('documentMeta')
          .set({ documentDate: '1985-03-12' })
          .where('assetId', '=', id)
          .execute(),
      );
    await withCopy(app, me.ctx, front.id);
    expect(await read(me, front.id, 'mine')).toMatchObject({
      ...{ originalName: 'front.jpg', kind: 'document', visibility: 'private' },
      ...{ takenAt: { local: '2024-05-01T10:20:30.000' }, edits: { turn: 90 } },
      ...{ tags: ['id'], people: ['Anna'], faces: [] },
      document: { title: 'ID card', date: '1985-03-12', page: 1, pages: 2 },
    });
    expect((await read(me, pages[1]!.id, 'mine'))?.document).toEqual({
      ...{ title: 'ID card', date: '1985-03-12', page: 2, pages: 2 },
    });
  });

  it("names a family album and the requester's own private one, never another member's", async () => {
    const f = newFamily();
    const me = await f.person('owner');
    const other = await f.person();
    const { id } = await seed(other);
    await link(other, (await album(other, { title: 'Family trip' })).id, id);
    await link(me, (await album(me, { title: 'My picks', visibility: 'private' })).id, id);
    await link(other, (await album(other, { title: 'Secret', visibility: 'private' })).id, id);
    expect((await read(me, id))?.albums).toEqual(['Family trip', 'My picks']);
  });

  it('a departed person sees only their own hidden albums', async () => {
    const f = newFamily();
    const me = await f.person();
    const other = await f.person();
    const { id } = await seed(me, { visibility: 'private' });
    const hidden = await album(me, { title: 'Mine', visibility: 'private' });
    await link(me, hidden.id, id);
    await link(me, (await album(other, { title: 'Family trip' })).id, id);
    await app
      .get(FamilyDb)
      .run(me.ctx, (trx) =>
        trx
          .updateTable('album')
          .set({ hiddenWithMemberAt: new Date() })
          .where('id', '=', hidden.id)
          .execute(),
      );
    expect((await read(me, id, 'departed'))?.albums).toEqual(['Mine']);
  });
});
