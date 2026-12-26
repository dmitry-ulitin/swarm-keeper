import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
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
const { newFamily, seed, seedFace, seedPerson } = kit;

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
    const none = { photoCount: 0, faceId: null };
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

  it('falls back when the chosen face names somebody else now', async () => {
    const a = await newFamily().person();
    const [person, other] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
    const mine = await face(a, { person, box: box(0.1) });
    const theirs = await face(a, { person: other, box: box(0.5) });
    await choose(a, person, theirs.id);
    expect(await faceOf(a, person)).toBe(mine.id);
  });
});
