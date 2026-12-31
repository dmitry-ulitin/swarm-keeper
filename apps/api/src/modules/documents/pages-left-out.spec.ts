import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
import { AlbumsModule } from '../albums/index.js';
import { AssetsModule } from '../assets/index.js';
import { ExportsModule } from '../exports/index.js';
import { FacesModule } from '../faces/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { startAuthApp } from '../identity/testing.js';
import { JobsModule } from '../jobs/index.js';
import { PeopleModule } from '../people/index.js';
import { PlacesModule } from '../places/index.js';
import { StorageModule } from '../storage/index.js';
import { TagsModule } from '../tags/index.js';
import { DocumentsModule } from './documents.module.js';
import { documentKit } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = documentKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startAuthApp([], {
    imports: [
      ...[StorageModule, JobsModule.forRoot({ worker: false }), AssetsModule, AlbumsModule],
      ...[TagsModule, PeopleModule, DocumentsModule, FacesModule, PlacesModule, ExportsModule],
    ],
  }));
});
afterAll(() => app.close());

describe('pages of a document', () => {
  it('are in no list, count or filter, whatever they had as photos', async () => {
    const who = await kit.newFamily().person('admin');
    const { ctx } = who;
    const taken = { takenAtLocal: '2026-05-01T10:00:00', takenAtOffset: 120 };
    const photo = await kit.seed(who, { ...taken, name: 'photo.jpg' });
    const { id, pages } = await kit.joined(who, [
      { ...taken, name: 'front.jpg' },
      { ...taken, name: 'back.jpg', kind: 'document', title: 'Back alone' },
    ]);
    const [front, back] = [pages[0]!.id, pages[1]!.id];
    const person = await kit.seedPerson(who, 'Anna');
    const album = (await who.post('/albums', { title: 'All', visibility: 'family' }).expect(201))
      .body as { id: string };
    await kit.seedTags(who, front, ['front-tag']);
    await kit.seedTags(who, back, ['back-tag']);
    await kit.seedFace(who, front, person);
    await kit.inFamily(who, async (trx) => {
      for (const assetId of [front, photo.id]) {
        await sql`insert into album_asset (family_id, album_id, asset_id, added_by)
          values (${ctx.familyId}, ${album.id}, ${assetId}, ${ctx.userId})`.execute(trx);
        await sql`insert into favorite (family_id, user_id, asset_id, marked)
          values (${ctx.familyId}, ${ctx.userId}, ${assetId}, true)`.execute(trx);
        await sql`insert into asset_place (asset_id, family_id, latitude, longitude)
          values (${assetId}, ${ctx.familyId}, 48.85, 2.35)`.execute(trx);
      }
      await sql`insert into asset_person (family_id, asset_id, person_id)
        values (${ctx.familyId}, ${back}, ${person})`.execute(trx);
    });

    for (const path of [
      '/timeline',
      '/timeline?favorite=true',
      '/timeline/summary',
      '/timeline/covers',
      '/documents',
      '/documents?q=back',
      '/documents/tags',
      '/tags',
      '/people',
      `/people/${person}`,
      `/timeline?person=${person}`,
      '/albums',
      `/albums/${album.id}`,
      `/albums/${album.id}/assets`,
      '/family/shown',
      '/faces/groups',
      '/map/summary',
      '/trash',
    ]) {
      const { status, text } = await who.get(path);
      expect(status, path).toBe(200);
      for (const page of [front, back]) expect(text, path).not.toContain(page);
      expect(text, path).not.toContain('-tag');
      expect(text, path).not.toContain('"page"');
    }
    const items = async (path: string) => (await who.get(path)).body.items as { id: string }[];
    expect((await items('/timeline')).map((i) => i.id)).toEqual([photo.id]);
    expect((await items('/documents')).map((i) => i.id)).toEqual([id]);
    expect((await who.get('/family/shown')).body).toMatchObject({ photos: 1, documents: 1 });
    expect((await who.get('/map/summary')).body).toMatchObject({ placed: 1, unplaced: 0 });
    expect((await who.get(`/albums/${album.id}`)).body).toMatchObject({ count: 1 });
    expect((await who.get('/people')).body.people[0]).toMatchObject({
      ...{ photoCount: 0, documentCount: 0, faceId: null },
    });
  });

  it('stay private when their album is shown to the family with its photos', async () => {
    const who = await kit.newFamily().person();
    const { ctx } = who;
    const photo = await kit.seed(who, { name: 'photo.jpg', visibility: 'private' });
    const single = await kit.seed(who, { name: 'single.jpg', visibility: 'private' });
    const seeds = ['front.jpg', 'back.jpg'].map((name) => ({
      name,
      visibility: 'private' as const,
    }));
    const { id, pages } = await kit.joined(who, seeds, { visibility: 'private' });
    const album = (await who.post('/albums', { title: 'Mine', visibility: 'private' }).expect(201))
      .body as { id: string };
    const inAlbum = [photo.id, single.id, pages[0]!.id];
    await kit.inFamily(who, async (trx) => {
      for (const assetId of inAlbum) {
        await sql`insert into album_asset (family_id, album_id, asset_id, added_by)
          values (${ctx.familyId}, ${album.id}, ${assetId}, ${ctx.userId})`.execute(trx);
      }
    });
    // A paper of one picture is not among the photos the question counts either.
    await who.post('/assets/kind', { ids: [single.id], kind: 'document' }).expect(200);

    await who.patch(`/albums/${album.id}`, { visibility: 'family', share: true }).expect(200);

    const rows = await kit.inFamily(who, (trx) =>
      trx
        .selectFrom('asset')
        .select(['id', 'visibility'])
        .where('id', 'in', [...inAlbum, id])
        .execute(),
    );
    const now = new Map(rows.map((row) => [row.id, row.visibility]));
    expect([...inAlbum, id].map((one) => now.get(one))).toEqual([
      ...['family', 'private', 'private', 'private'],
    ]);
  });

  it('are nothing one can tag, place or put into an album', async () => {
    const who = await kit.newFamily().person();
    const { pages } = await kit.joined(who, [{}, {}]);
    const album = (await who.post('/albums', { title: 'All', visibility: 'family' }).expect(201))
      .body as { id: string };
    const ids = [pages[0]!.id];
    await who.post('/assets/tags', { ids, add: ['x'], remove: [] }).expect(404);
    await who.post(`/albums/${album.id}/assets`, { ids }).expect(404);
    await who
      .post('/assets/place', { ids, place: { latitude: 1, longitude: 1 } })
      .expect(({ status }) => expect([400, 404]).toContain(status));
    await who.get(`/assets/${ids[0]}/faces`).expect(404);
  });
});
