import { setTimeout } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
import { GROUP_FACES } from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person, Seed } from '../assets/people.testing.js';
import { type FaceSeed, FakeEngine, faceKit } from '../faces/testing.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import type { PersonCard, PersonSummary } from './people.service.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = faceKit(() => ({ app, db, auth }));
const { newFamily, seed, seedFace, seedPerson, inFamily } = kit;
const { lone, touched, stateOf, jobsOf, events } = kit;

beforeAll(async () => {
  ({ app, db, auth } = await kit.startFacesApp({ engine: new FakeEngine() }));
});
afterAll(() => app.close());

/** A face on a photo of its own. */
async function face(who: Person, o: FaceSeed, photo: Seed = {}) {
  const { id: assetId } = await seed(who, photo);
  return { id: await seedFace(who, assetId, o), assetId };
}
const box = (side: number) => ({ x: 0, y: 0, w: side, h: side });
const card = async (who: Person, id: string) =>
  (await who.get(`/people/${id}`).expect(200)).body as PersonCard;
const inList = async (who: Person, id: string) =>
  ((await who.get('/people').expect(200)).body as { people: PersonSummary[] }).people.find(
    (p) => p.id === id,
  )!;
const choose = (who: Person, personId: string, faceId: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx.updateTable('person').set({ faceId }).where('id', '=', personId).execute(),
    );
/** The list and the card always say the same. */
async function faceOf(who: Person, id: string) {
  const { faceId } = await card(who, id);
  expect((await inList(who, id)).faceId).toBe(faceId);
  return faceId;
}

describe('faces and photos of a person', () => {
  it('nobody has a new person’s photos', async () => {
    const a = await newFamily().person();
    const none = { photoCount: 0, faceId: null, faceVersion: 0 };
    expect((await a.post('/people', { name: 'Анна' }).expect(201)).body).toMatchObject({
      ...none,
      suggestedCount: 0,
    });
    const id = await seedPerson(a, 'Борис');
    expect(await inList(a, id)).toMatchObject(none);
    expect(await inList(a, id)).not.toHaveProperty('suggestedCount');
  });

  it('counts photos, one with the person twice once', async () => {
    const a = await newFamily().person();
    const person = await seedPerson(a, 'Анна');
    const { assetId } = await face(a, { person });
    await seedFace(a, assetId, { person, box: box(0.1) });
    await face(a, { person, drawn: true });
    for (const o of [{ suggested: person }, { person, state: 'deleted' as const }]) {
      await face(a, o);
    }
    for (const o of [{ deleted: true }, { kind: 'document' as const }])
      await face(a, { person }, o);
    expect(await inList(a, person)).toMatchObject({ photoCount: 2 });
    expect(await card(a, person)).toMatchObject({ photoCount: 2 });
  });

  it('counts the faces of their suggestion, as New faces does', async () => {
    const a = await newFamily().person();
    const person = await seedPerson(a, 'Анна');
    const { assetId } = await face(a, { suggested: person });
    await seedFace(a, assetId, { suggested: person, box: box(0.1) });
    await face(a, { suggested: person });
    await face(a, { person });
    await face(a, { suggested: person, state: 'deleted' });
    await face(a, { suggested: person }, { deleted: true });
    await face(a, { suggested: person }, { kind: 'document' });
    const { suggestedCount } = await card(a, person);
    expect(suggestedCount).toBe(3);
    const { groups } = (await a.get(`/faces/groups?person=${person}`).expect(200)).body as {
      groups: { count: number }[];
    };
    expect(groups).toMatchObject([{ count: suggestedCount }]);
  });

  it('picks the largest named face that has a picture', async () => {
    const a = await newFamily().person();
    const person = await seedPerson(a, 'Анна');
    await face(a, { person, box: box(0.9), drawn: true });
    expect(await faceOf(a, person)).toBeNull();
    await face(a, { person, box: box(0.2) });
    const largest = await face(a, { person, box: box(0.5) });
    await face(a, { person, box: box(0.3) });
    await face(a, { suggested: person, box: box(0.8) });
    expect(await faceOf(a, person)).toBe(largest.id);
    const drawn = await face(a, { person, box: box(0.6), drawn: true, pictureKey: 'made' });
    expect(await faceOf(a, person)).toBe(drawn.id);
  });

  it('shows the chosen face to those who see its photo, others get one they see', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const person = await seedPerson(a, 'Анна');
    const largest = await face(a, { person, box: box(0.5) });
    const chosen = await face(a, { person, box: box(0.1) }, { visibility: 'private' });
    await choose(a, person, chosen.id);
    expect(await faceOf(a, person)).toBe(chosen.id);
    expect(await faceOf(b, person)).toBe(largest.id);
  });

  it('falls back while the chosen face’s photo is in the trash', async () => {
    const a = await newFamily().person();
    const person = await seedPerson(a, 'Анна');
    const largest = await face(a, { person, box: box(0.5) });
    const chosen = await face(a, { person, box: box(0.1) });
    await choose(a, person, chosen.id);
    await a.post('/assets/delete', { ids: [chosen.assetId] }).expect(200);
    expect(await faceOf(a, person)).toBe(largest.id);
    await a.post('/assets/restore', { ids: [chosen.assetId] }).expect(200);
    expect(await faceOf(a, person)).toBe(chosen.id);
  });

  it('falls back while the chosen face has no picture', async () => {
    const a = await newFamily().person();
    const person = await seedPerson(a, 'Анна');
    const largest = await face(a, { person, box: box(0.5) });
    const drawn = await face(a, { person, box: box(0.1), drawn: true });
    await choose(a, person, drawn.id);
    expect(await faceOf(a, person)).toBe(largest.id);
    // Found once, and no longer by a later model: its picture went with its `blob_face`.
    const lost = await face(a, { person, box: box(0.1) });
    await choose(a, person, lost.id);
    expect(await faceOf(a, person)).toBe(lost.id);
    await app.get(FamilyDb).run(a.ctx, (trx) =>
      trx
        .deleteFrom('blobFace')
        .where('id', '=', (eb) =>
          eb
            .selectFrom('face')
            .select('blobFaceId')
            .where('id', '=', lost.id)
            .$asScalar()
            .$notNull(),
        )
        .execute(),
    );
    expect(await faceOf(a, person)).toBe(largest.id);
  });

  it('says which version of its photo the face is on, chosen or not', async () => {
    const a = await newFamily().person();
    const person = await seedPerson(a, 'Анна');
    const large = await face(a, { person, box: box(0.5) });
    const small = await face(a, { person, box: box(0.1) });
    const turned = (assetId: string, pictureVersion: number) =>
      inFamily(a, (trx) =>
        trx.updateTable('asset').set({ pictureVersion }).where('id', '=', assetId).execute(),
      );
    await turned(large.assetId, 3);
    await turned(small.assetId, 5);
    expect(await inList(a, person)).toMatchObject({ faceId: large.id, faceVersion: 3 });
    await choose(a, person, small.id);
    expect(await inList(a, person)).toMatchObject({ faceId: small.id, faceVersion: 5 });
    expect(await card(a, person)).toMatchObject({ faceId: small.id, faceVersion: 5 });
  });

  it('falls back when the chosen face names somebody else now', async () => {
    const a = await newFamily().person();
    const [person, other] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
    const mine = await face(a, { person, box: box(0.1) });
    const theirs = await face(a, { person: other, box: box(0.5) });
    await choose(a, person, theirs.id);
    expect(await faceOf(a, person)).toBe(mine.id);
  });
});

describe('PUT /people/:id/face', () => {
  const put = (who: Person, id: string, faceId: unknown) =>
    who.put(`/people/${id}/face`, { faceId });

  it('chooses the face shown, and null goes back to the archive’s own choice', async () => {
    const a = await newFamily().person();
    const person = await seedPerson(a, 'Анна');
    const largest = await face(a, { person, box: box(0.5) });
    const small = await face(a, { person, box: box(0.1) });
    const before = await card(a, person);
    const chosen = (await put(a, person, small.id).expect(200)).body as PersonCard;
    expect(chosen).toMatchObject({ id: person, faceId: small.id });
    expect(chosen.version).not.toBe(before.version);
    // The same again changes nothing.
    expect((await put(a, person, small.id).expect(200)).body).toEqual(chosen);
    expect((await put(a, person, null).expect(200)).body).toMatchObject({ faceId: largest.id });
    expect(await events(a, 'person.update')).toMatchObject(
      Array(2).fill({ targetType: 'person', targetId: person, params: { fields: ['face'] } }),
    );
  });

  it('keeps a frame whose picture is not made yet, showing another until then', async () => {
    const a = await newFamily().person();
    const person = await seedPerson(a, 'Анна');
    const found = await face(a, { person });
    const drawn = await face(a, { person, drawn: true });
    expect((await put(a, person, drawn.id).expect(200)).body).toMatchObject({ faceId: found.id });
    await inFamily(a, (trx) =>
      trx.updateTable('face').set({ pictureKey: 'made' }).where('id', '=', drawn.id).execute(),
    );
    expect(await faceOf(a, person)).toBe(drawn.id);
  });

  it('takes only a face named as them, on a photo the caller sees', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person('owner')];
    const [person, other] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
    const wrong = [
      await face(a, { person: other }),
      await face(a, { suggested: person }),
      await face(a, { person }, { deleted: true }),
      await face(a, { person }, { visibility: 'private' }),
    ];
    for (const { id } of wrong) {
      const res = await put(b, person, id);
      expect([res.status, res.body]).toEqual([404, { code: 'NOT_FOUND', params: {} }]);
    }
    for (const value of [undefined, 'x', 1]) {
      const res = await put(b, person, value);
      expect([res.status, res.body]).toEqual([
        400,
        { code: 'INVALID_REQUEST', params: { field: 'faceId' } },
      ]);
    }
    expect((await put(await newFamily().person(), person, null)).body).toEqual({
      ...{ code: 'PERSON_NOT_FOUND', params: { id: person } },
    });
  });

  it('is for whoever may change the card: a viewer only their own', async () => {
    const f = newFamily();
    const [a, viewer] = [await f.person('admin'), await f.person('viewer')];
    const person = await seedPerson(a, 'Анна');
    const { id } = await face(a, { person });
    const res = await put(viewer, person, id);
    expect([res.status, res.body]).toEqual([403, { code: 'FORBIDDEN', params: { id: person } }]);
    await inFamily(a, (trx) =>
      trx
        .updateTable('person')
        .set({ userId: viewer.ctx.userId })
        .where('id', '=', person)
        .execute(),
    );
    await put(viewer, person, id).expect(200);
  });
});

describe('deleting a person', () => {
  it('their faces are open and wait for grouping, everybody’s and in the trash too', async () => {
    const f = newFamily();
    const [a, b] = [await f.person('admin'), await f.person()];
    const person = await seedPerson(a, 'Анна');
    const other = await seedPerson(a, 'Борис');
    const named = [
      await lone(a, { person }),
      await lone(b, { person }, { visibility: 'private' }),
      await lone(b, { person }, { deleted: true }),
      await lone(a, { person, drawn: true, pictureKey: 'made' }),
    ];
    const suggested = await lone(a, { suggested: person });
    const deleted = await lone(a, { person, state: 'deleted' });
    const kept = [await lone(a, { person: other }), await lone(a, { suggested: other })];
    await a.del(`/people/${person}`).expect(204);
    for (const { id } of [...named, suggested]) {
      expect(await stateOf(a, id)).toEqual({
        ...{ state: 'open', personId: null, namedBy: null, groupId: null },
        ...{ suggestedId: null, similarity: null, placedAt: null },
      });
    }
    expect(await stateOf(a, deleted.id)).toMatchObject({ state: 'deleted' });
    expect(await stateOf(a, kept[0].id)).toMatchObject({ state: 'named', personId: other });
    expect(await stateOf(a, kept[1].id)).toMatchObject({ suggestedId: other });
    expect(await touched(a, [...named, ...kept])).toEqual(named.map((n) => n.assetId).sort());
    expect((await jobsOf(a, GROUP_FACES)).length).toBeGreaterThan(0);
  });

  it('does not collide with a photo of theirs being hidden', async () => {
    const f = newFamily();
    const [a, b] = [await f.person('admin'), await f.person()];
    for (let i = 0; i < 5; i++) {
      const person = await seedPerson(a, `Анна ${i}`);
      const photos = [];
      for (let n = 0; n < 4; n++) photos.push(await lone(b, { person }));
      const [hidden, gone] = await Promise.all([
        b.post('/assets/visibility', {
          ids: photos.map((p) => p.assetId),
          visibility: 'private',
        }),
        a.del(`/people/${person}`),
      ]);
      expect([hidden.status, gone.status]).toEqual([200, 204]);
      for (const { id } of photos) {
        expect(await stateOf(a, id)).toMatchObject({ state: 'open', placedAt: null });
      }
    }
  });

  it('a face named as them while the card was waited for is nobody’s either', async () => {
    const a = await newFamily().person('admin');
    const person = await seedPerson(a, 'Анна');
    const { id } = await lone(a);
    let gone!: Promise<{ status: number }>;
    await inFamily(a, async (trx) => {
      await trx
        .updateTable('face')
        .set({ state: 'named', personId: person })
        .where('id', '=', id)
        .execute();
      await trx.updateTable('person').set({ facesStale: true }).where('id', '=', person).execute();
      gone = a.del(`/people/${person}`).then((r) => r);
      await setTimeout(300);
    });
    expect((await gone).status).toBe(204);
    expect(await stateOf(a, id)).toMatchObject({ state: 'open', personId: null, placedAt: null });
  });
});
