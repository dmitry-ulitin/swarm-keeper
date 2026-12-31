import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DB, type Database, FamilyDb } from '../../database/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { BLOB_STORAGE, type BlobStorage, faceKey } from '../storage/index.js';
import type { PhotoFaces } from './faces.service.js';
import { FakeEngine, faceKit } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = faceKit(() => ({ app, db, auth }));
const { newFamily, seed, seedFace, seedGroup, seedPerson } = kit;

beforeAll(async () => {
  ({ app, db, auth } = await kit.startFacesApp({ engine: new FakeEngine() }));
});
afterAll(() => app.close());

const inFamily = <T>(who: Person, fn: (trx: Transaction<DB>) => Promise<T>) =>
  app.get(FamilyDb).run(who.ctx, fn);
const ofPhoto = async (who: Person, id: string) =>
  (await who.get(`/assets/${id}/faces`).expect(200)).body as PhotoFaces;
const box = (x: number, y = 0.1) => ({ x, y, w: 0.1, h: 0.2 });
const NOT_FOUND = { code: 'NOT_FOUND', params: {} };
const NOT_READY = { code: 'PREVIEW_NOT_READY', params: {} };

describe('GET /assets/:id/faces', () => {
  it('lists the faces left to right, with who they are or may be', async () => {
    const a = await newFamily().person();
    const { id } = await seed(a);
    const [anna, boris] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
    const open = await seedFace(a, id, { box: box(0.8), group: await seedGroup(a) });
    const named = await seedFace(a, id, { box: box(0.4), person: anna });
    const waiting = await seedFace(a, id, { box: box(0.6) });
    const suggested = await seedFace(a, id, { box: box(0.1), suggested: boris });
    const again = await seedFace(a, id, { box: box(0.5), person: anna, drawn: true });
    await seedFace(a, id, { box: box(0.2), person: anna, state: 'deleted' });
    const may = { assetId: id, pictureVersion: 0, canName: true, canDelete: true };
    expect(await ofPhoto(a, id)).toEqual({
      status: 'ready',
      faces: [
        {
          ...{ id: suggested, ...box(0.1), ...may },
          ...{ state: 'suggested', person: { id: boris, name: 'Борис' } },
        },
        ...[
          { id: named, x: 0.4 },
          { id: again, x: 0.5 },
        ].map((f) => ({
          ...{ id: f.id, ...box(f.x), ...may },
          ...{ state: 'named', person: { id: anna, name: 'Анна' } },
        })),
        { id: waiting, ...box(0.6), ...may, state: 'open', person: null },
        { id: open, ...box(0.8), ...may, state: 'open', person: null },
      ],
    });
  });

  it('a face whose person is gone, or drawn and without a name, is open', async () => {
    const a = await newFamily().person('admin');
    const { id } = await seed(a);
    const anna = await seedPerson(a, 'Анна');
    await seedFace(a, id, { box: box(0.1), person: anna });
    await seedFace(a, id, { box: box(0.2), drawn: true, state: 'open' });
    await a.del(`/people/${anna}`).expect(204);
    expect((await ofPhoto(a, id)).faces.map((f) => [f.state, f.person])).toEqual([
      ['open', null],
      ['open', null],
    ]);
  });

  it('says whether the photo was looked at', async () => {
    const a = await newFamily().person();
    const { id, blobId } = await seed(a);
    const set = (facesStatus: string | null) =>
      inFamily(a, (trx) =>
        trx.updateTable('blob').set({ facesStatus }).where('id', '=', blobId).execute(),
      );
    for (const [stored, status] of [
      [null, 'waiting'],
      ['pending', 'waiting'],
      ['ready', 'ready'],
      ['failed', 'failed'],
    ] as const) {
      await set(stored);
      expect(await ofPhoto(a, id)).toEqual({ status, faces: [] });
    }
    // Without previews there is nothing to look at, now or later.
    const broken = await seed(a, { failed: true });
    expect((await ofPhoto(a, broken.id)).status).toBe('failed');
  });

  it('a video, a document, a photo in the trash and an unknown one are NOT_FOUND', async () => {
    const a = await newFamily().person();
    for (const id of [
      (await seed(a, { kind: 'video' })).id,
      (await seed(a, { kind: 'document' })).id,
      (await seed(a, { deleted: true })).id,
      randomUUID(),
      'not-a-uuid',
    ]) {
      expect((await a.get(`/assets/${id}/faces`).expect(404)).body).toEqual(NOT_FOUND);
    }
  });

  it('says what the caller may do: every role on family photos', async () => {
    const f = newFamily();
    const a = await f.person();
    const { id } = await seed(a);
    await seedFace(a, id);
    for (const [role, canName, canDelete] of [
      ['owner', true, true],
      ['admin', true, true],
      ['member', true, true],
      ['viewer', true, false],
    ] as const) {
      const who = await f.person(role);
      expect((await ofPhoto(who, id)).faces, role).toMatchObject([{ canName, canDelete }]);
    }
  });

  it('a viewer may delete the frames they drew, and faces on their own photos', async () => {
    const f = newFamily();
    const [a, viewer] = [await f.person(), await f.person('viewer')];
    const theirs = await seed(a);
    const anna = await seedPerson(a, 'Анна');
    const drawn = { drawn: true, person: anna };
    await seedFace(a, theirs.id, { ...drawn, box: box(0.1), createdBy: viewer.ctx.userId });
    await seedFace(a, theirs.id, { ...drawn, box: box(0.2), createdBy: a.ctx.userId });
    expect((await ofPhoto(viewer, theirs.id)).faces.map((x) => x.canDelete)).toEqual([true, false]);
    // Theirs from when they were a member.
    for (const visibility of ['family', 'private'] as const) {
      const own = await seed(viewer, { visibility });
      await seedFace(viewer, own.id);
      expect((await ofPhoto(viewer, own.id)).faces).toMatchObject([
        { canName: true, canDelete: true },
      ]);
    }
  });
});

describe('GET /faces/:id/picture', () => {
  it('redirects to the picture, found or drawn, as thumbnails do', async () => {
    const f = newFamily();
    const [a, viewer] = [await f.person(), await f.person('viewer')];
    const { id } = await seed(a);
    const found = await seedFace(a, id);
    const drawnKey = faceKey(a.ctx.familyId, randomUUID());
    const drawn = await seedFace(a, id, { drawn: true, state: 'open', pictureKey: drawnKey });
    const { pictureKey } = await inFamily(a, (trx) =>
      trx.selectFrom('blobFace').select('pictureKey').executeTakeFirstOrThrow(),
    );
    const storage = app.get<BlobStorage>(BLOB_STORAGE);
    for (const [face, key] of [
      [found, pictureKey],
      [drawn, drawnKey],
    ]) {
      await storage.put(key, new TextEncoder().encode(key), 'image/webp');
      const res = await viewer.get(`/faces/${face}/picture`).expect(302);
      expect(res.headers['cache-control']).toBe('private, max-age=3000');
      const picture = await fetch(res.headers['location']!);
      expect(picture.headers.get('content-type')).toBe('image/webp');
      expect(picture.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
      expect(await picture.text()).toBe(key);
    }
  });

  it('a picture not made yet is PREVIEW_NOT_READY, and not cached', async () => {
    const a = await newFamily().person();
    const person = await seedPerson(a, 'Анна');
    const face = await seedFace(a, (await seed(a)).id, { drawn: true, person });
    const res = await a.get(`/faces/${face}/picture`).expect(404);
    expect(res.body).toEqual(NOT_READY);
    expect(res.headers['cache-control'] ?? '').not.toContain('max-age=3000');
  });

  it('a deleted face, one on a document or in the trash, and an unknown one are NOT_FOUND', async () => {
    const a = await newFamily().person();
    for (const face of [
      await seedFace(a, (await seed(a)).id, { state: 'deleted' }),
      await seedFace(a, (await seed(a, { kind: 'document' })).id),
      await seedFace(a, (await seed(a, { deleted: true })).id),
      randomUUID(),
      'not-a-uuid',
    ]) {
      expect((await a.get(`/faces/${face}/picture`).expect(404)).body).toEqual(NOT_FOUND);
    }
  });
});
