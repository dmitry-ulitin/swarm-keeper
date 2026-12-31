import { setTimeout } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
import { CROP_FACE, GROUP_FACES } from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person, Seed } from '../assets/people.testing.js';
import { ProcessBlob } from '../assets/process-blob.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import type { FaceAnswer, MarkedFace, RefuseAnswer } from './answers.service.js';
import type { PhotoFaces } from './faces.service.js';
import { FindFaces } from './find-faces.js';
import { GroupFaces } from './group-faces.js';
import type { FaceGroupPage } from './groups.service.js';
import { FakeEngine, type FaceSeed, faceKit } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const engine = new FakeEngine();
const kit = faceKit(() => ({ app, db, auth }));
const { newFamily, seed, seedFace, seedGroup, seedPerson, vector, inFamily } = kit;
const { lone, touched, stateOf, refusedFor, jobsOf, events } = kit;

beforeAll(async () => {
  ({ app, db, auth } = await kit.startFacesApp({ engine }));
});
afterAll(() => app.close());

const FACES_GONE = { code: 'FACES_GONE', params: {} };
const NOT_FOUND = { code: 'NOT_FOUND', params: {} };
const invalid = (field: string) => ({ code: 'INVALID_REQUEST', params: { field } });
/** Two of one person are alike by 0.8. */
const NOISE = 0.5;

const list = async (who: Person, query = '') =>
  (await who.get(`/faces/groups${query}`).expect(200)).body as FaceGroupPage;
const name = async (who: Person, body: object) =>
  (await who.post('/faces/name', body).expect(200)).body as FaceAnswer;
const refuse = async (who: Person, body: object) =>
  (await who.post('/faces/refuse', body).expect(200)).body as RefuseAnswer;
const mark = async (who: Person, assetId: string, body: object) =>
  (await who.post(`/assets/${assetId}/faces`, body).expect(201)).body as MarkedFace;
const group = (who: Person) => app.get(GroupFaces).run({ familyId: who.ctx.familyId });
const lones = async (who: Person, n: number, o: FaceSeed, photo: Seed = {}) => {
  const made = [];
  for (let i = 0; i < n; i++) made.push(await lone(who, o, photo));
  return made;
};
const ids = (faces: { id: string }[]) => faces.map((f) => f.id);
const photosOf = (faces: { assetId: string }[]) => faces.map((f) => f.assetId).sort();
const people = async (who: Person) =>
  ((await who.get('/people').expect(200)).body as { people: { id: string; name: string }[] })
    .people;
const stalePeople = async (who: Person) =>
  (
    await inFamily(who, (trx) =>
      trx.selectFrom('person').select('id').where('facesStale', '=', true).execute(),
    )
  ).map((p) => p.id);
const staleGroups = async (who: Person) =>
  (
    await inFamily(who, (trx) =>
      trx.selectFrom('faceGroup').select('id').where('stale', '=', true).execute(),
    )
  ).map((g) => g.id);

describe('naming', () => {
  it('names a group: every face, the person stale, one grouping asked for, one audit event', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const g = await seedGroup(a);
    const faces = await lones(a, 3, { group: g });
    const { asOf } = await list(a);
    const answer = await name(a, { group: `g:${g}`, asOf, personId: anna });
    expect(answer).toEqual({
      ...{ actionId: expect.any(String), count: 3 },
      person: { id: anna, name: 'Анна' },
    });
    for (const { id } of faces) {
      expect(await stateOf(a, id)).toMatchObject({
        ...{ state: 'named', personId: anna, namedBy: a.ctx.userId },
        ...{ groupId: null, suggestedId: null, similarity: null },
      });
    }
    expect(await stalePeople(a)).toEqual([anna]);
    expect(await staleGroups(a)).toEqual([g]);
    expect(await jobsOf(a, GROUP_FACES)).toHaveLength(1);
    expect(await touched(a, faces)).toEqual(photosOf(faces));
    const [event, ...more] = await events(a, 'face.');
    expect(more).toEqual([]);
    expect(event).toEqual({
      ...{ actorId: a.ctx.userId, action: 'face.name' },
      ...{ targetType: 'face_action', targetId: answer.actionId },
      params: { personId: anna, assetIds: expect.any(Array) },
    });
    expect([...(event.params as { assetIds: string[] }).assetIds].sort()).toEqual(photosOf(faces));
    expect((await list(a)).total).toBe(0);
  });

  it('confirms a suggestion', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const [face] = await lones(a, 1, { suggested: anna });
    const { asOf } = await list(a);
    expect(await name(a, { group: `p:${anna}`, asOf, personId: anna })).toMatchObject({ count: 1 });
    expect(await stateOf(a, face.id)).toMatchObject({ state: 'named', personId: anna });
  });

  it('`except`: they stay open, wait for grouping and are not that person', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const g = await seedGroup(a);
    const [one, two, out] = await lones(a, 3, { group: g });
    const { asOf } = await list(a);
    const answer = await name(a, {
      ...{ group: `g:${g}`, asOf, personId: anna },
      except: [out.id],
    });
    expect(answer.count).toBe(2);
    expect(await stateOf(a, out.id)).toMatchObject({
      ...{ state: 'open', personId: null, groupId: null, suggestedId: null, placedAt: null },
    });
    expect(await refusedFor(a, out.id)).toEqual([anna]);
    expect(await refusedFor(a, one.id)).toEqual([]);
    expect(await stateOf(a, two.id)).toMatchObject({ state: 'named' });
    // Nobody left to name: nothing is done, not even the refusals.
    const other = await seedGroup(a);
    const [only] = await lones(a, 1, { group: other });
    const all = { group: `g:${other}`, asOf: (await list(a, '?rare=true')).asOf };
    const res = await a.post('/faces/name', { ...all, except: [only.id], personId: anna });
    expect([res.status, res.body]).toEqual([409, FACES_GONE]);
    expect(await refusedFor(a, only.id)).toEqual([]);
  });

  it('`asOf`: a face put there later is not named and stays', async () => {
    const a = await newFamily().person();
    const g = await seedGroup(a);
    const early = await lone(a, { group: g, placedAt: new Date('2026-05-01T10:00:00.123Z') });
    // As the database may keep it, finer than an `asOf` can say.
    await inFamily(a, (trx) =>
      sql`update face set placed_at = placed_at + interval '456 microseconds'
        where id = ${early.id}`.execute(trx),
    );
    const { asOf } = await list(a, '?rare=true');
    expect(asOf).toBe('2026-05-01T10:00:00.123Z');
    const late = await lone(a, { group: g, placedAt: new Date('2026-05-01T10:00:00.124Z') });
    expect(await name(a, { group: `g:${g}`, asOf, name: 'Анна' })).toMatchObject({ count: 1 });
    expect(await stateOf(a, early.id)).toMatchObject({ state: 'named' });
    expect(await stateOf(a, late.id)).toMatchObject({ state: 'open', groupId: g });
  });

  it('skips a photo trashed, hidden or made a document since; all gone is FACES_GONE', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const g = await seedGroup(a);
    const faces = await lones(a, 4, { group: g });
    const { asOf } = await list(b);
    const body = { group: `g:${g}`, asOf, name: 'Анна' };
    await a.post('/assets/delete', { ids: [faces[0].assetId] }).expect(200);
    await a.post('/assets/visibility', { ids: [faces[1].assetId], visibility: 'private' });
    await a.post('/assets/kind', { ids: [faces[2].assetId], kind: 'document' }).expect(200);
    expect(await name(b, body)).toMatchObject({ count: 1 });
    expect(await stateOf(a, faces[3].id)).toMatchObject({ state: 'named' });
    for (const { id } of faces.slice(0, 3)) {
      expect(await stateOf(a, id)).toMatchObject({ state: 'open' });
    }
    // Before a new card would be made.
    const res = await b.post('/faces/name', { ...body, name: 'Борис' });
    expect([res.status, res.body]).toEqual([409, FACES_GONE]);
    expect((await people(b)).map((p) => p.name)).toEqual(['Анна']);
  });

  it('two people name one group at once: the first one’s name stays everywhere', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const g = await seedGroup(a);
    const faces = await lones(a, 5, { group: g });
    const { asOf } = await list(a);
    const answers = await Promise.all(
      [a, b].map((who, i) =>
        who.post('/faces/name', { group: `g:${g}`, asOf, name: ['Анна', 'Борис'][i] }),
      ),
    );
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(answers.find((r) => r.status === 409)!.body).toEqual(FACES_GONE);
    const { person } = answers.find((r) => r.status === 200)!.body as FaceAnswer;
    for (const { id } of faces)
      expect(await stateOf(a, id)).toMatchObject({ personId: person!.id });
    expect(await people(a)).toMatchObject([person]);
  });

  it('two people give two groups one new name at once: one card', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const [g1, g2] = [await seedGroup(a), await seedGroup(a)];
    await lones(a, 2, { group: g1 });
    await lones(a, 2, { group: g2 });
    const { asOf } = await list(a, '?rare=true');
    const [one, two] = await Promise.all([
      name(a, { group: `g:${g1}`, asOf, name: 'Анна' }),
      name(b, { group: `g:${g2}`, asOf, name: 'анна' }),
    ]);
    expect(one.person).toEqual(two.person);
    expect(await people(a)).toHaveLength(1);
  });

  it('a name somebody has, in any case and with spaces around, is that person', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const { id } = await lone(a);
    expect((await name(a, { faceIds: [id], name: '  аННа ' })).person).toEqual({
      ...{ id: anna, name: 'Анна' },
    });
    expect(await people(a)).toHaveLength(1);
  });

  it('a name nobody has makes a card with the name alone', async () => {
    const a = await newFamily().person();
    const { id } = await lone(a);
    const { person } = await name(a, { faceIds: [id], name: ' Баба Валя ' });
    expect(person).toEqual({ id: expect.any(String), name: 'Баба Валя' });
    expect((await a.get(`/people/${person!.id}`).expect(200)).body).toMatchObject({
      ...{ name: 'Баба Валя', surname: null, birthDate: null, contacts: [], userId: null },
      ...{ photoCount: 1, faceId: id },
    });
    expect(await events(a, 'person.')).toMatchObject([
      { action: 'person.create', targetId: person!.id, params: {} },
    ]);
  });

  it('a named face keeps its name, given by its id or meanwhile', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const [anna, boris] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
    const g = await seedGroup(a);
    const [named, open] = await lones(a, 2, { group: g });
    const { asOf } = await list(a, '?rare=true');
    await name(b, { faceIds: [named.id], personId: boris });
    const answer = await name(a, { group: `g:${g}`, asOf, personId: anna });
    expect(answer.count).toBe(1);
    expect(await stateOf(a, open.id)).toMatchObject({ personId: anna });
    const res = await a.post('/faces/name', { faceIds: [named.id], personId: anna });
    expect([res.status, res.body]).toEqual([409, FACES_GONE]);
    expect(await stateOf(a, named.id)).toMatchObject({ personId: boris, namedBy: b.ctx.userId });
    expect(await refusedFor(a, named.id)).toEqual([]);
  });

  it('an unknown person, or another family’s, is PERSON_NOT_FOUND', async () => {
    const [a, b] = [await newFamily().person(), await newFamily().person()];
    const theirs = await seedPerson(b, 'Анна');
    const { id } = await lone(a);
    const res = await a.post('/faces/name', { faceIds: [id], personId: theirs });
    expect([res.status, res.body]).toEqual([
      404,
      { code: 'PERSON_NOT_FOUND', params: { id: theirs } },
    ]);
    expect(await stateOf(a, id)).toMatchObject({ state: 'open' });
  });

  it('one person twice on one photo: both are named, the photo counts once', async () => {
    const a = await newFamily().person();
    const g = await seedGroup(a);
    const { assetId } = await seed(a).then((p) => ({ assetId: p.id }));
    for (const x of [0.1, 0.6]) {
      await seedFace(a, assetId, { group: g, box: { x, y: 0.1, w: 0.2, h: 0.2 } });
    }
    const { asOf } = await list(a, '?rare=true');
    const { person, count } = await name(a, { group: `g:${g}`, asOf, name: 'Анна' });
    expect(count).toBe(2);
    expect((await a.get(`/people/${person!.id}`)).body).toMatchObject({ photoCount: 1 });
    expect(await events(a, 'face.')).toMatchObject([{ params: { assetIds: [assetId] } }]);
  });

  it('waits and tries again when it meets a change that locks the other way round', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const { id } = await lone(a);
    let answer!: Promise<FaceAnswer>;
    await inFamily(a, async (trx) => {
      await trx.selectFrom('person').select('id').where('id', '=', anna).forUpdate().execute();
      answer = name(a, { faceIds: [id], personId: anna });
      // The answer holds the face by now, and waits for the card.
      await setTimeout(300);
      await trx.selectFrom('face').select('id').where('id', '=', id).forUpdate().execute();
    });
    expect(await answer).toMatchObject({ count: 1 });
  });
});

describe('what others have', () => {
  it('a photo being hidden at that very moment is waited for, and passed over', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const { id, assetId } = await lone(a);
    let res!: Promise<{ status: number; body: unknown }>;
    await inFamily(a, async (trx) => {
      await trx
        .updateTable('asset')
        .set({ visibility: 'private' })
        .where('id', '=', assetId)
        .execute();
      res = b.post('/faces/name', { faceIds: [id], name: 'Анна' }).then((r) => r);
      await setTimeout(300);
    });
    const { status, body } = await res;
    expect([status, body]).toEqual([409, FACES_GONE]);
    expect(await stateOf(a, id)).toMatchObject({ state: 'open' });
  });

  it('naming a family group leaves another’s private face alone and says nothing of it', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const g = await seedGroup(a);
    const shared = await lones(a, 3, { group: g });
    const secret = await lone(a, { group: g }, { visibility: 'private' });
    const { asOf } = await list(b);
    const answer = await name(b, {
      ...{ group: `g:${g}`, asOf, name: 'Анна' },
      // An excepted face one does not see is not even answered about.
      except: [secret.id],
    });
    expect(answer.count).toBe(3);
    expect(JSON.stringify([answer, await events(a, 'face.')])).not.toContain(secret.assetId);
    expect(await stateOf(a, secret.id)).toMatchObject({ state: 'open', groupId: g });
    expect(await refusedFor(a, secret.id)).toEqual([]);
    expect(await touched(a, [secret])).toEqual([]);
    expect(await touched(a, shared)).toHaveLength(3);
  });

  it('a face one does not see, one of another family and one that never was are all the same', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person('owner')];
    const anna = await seedPerson(a, 'Анна');
    const g = await seedGroup(a);
    const secret = await lone(a, { suggested: anna }, { visibility: 'private' });
    const grouped = await lone(a, { group: g }, { visibility: 'private' });
    const elsewhere = await lone(await newFamily().person());
    const seen = await lone(a, { suggested: anna });
    const never = '01900000-0000-7000-8000-0000000000aa';
    const asOf = new Date().toISOString();
    const targets = [
      ...[secret.id, elsewhere.id, never].map((id) => ({ faceIds: [id] })),
      ...[`g:${g}`, `g:${never}`].map((key) => ({ group: key, asOf })),
    ];
    for (const [route, body] of [
      ['name', { personId: anna }],
      ['delete', {}],
    ] as const) {
      for (const target of targets) {
        const res = await b.post(`/faces/${route}`, { ...target, ...body });
        expect([res.status, res.body], JSON.stringify(target)).toEqual([409, FACES_GONE]);
      }
    }
    for (const target of targets.slice(0, 3)) {
      const res = await b.post('/faces/refuse', { ...target, personId: anna });
      expect([res.status, res.body]).toEqual([409, FACES_GONE]);
    }
    // Beside a face one sees they change nothing in the answer.
    expect(await name(b, { faceIds: [secret.id, never, seen.id], personId: anna })).toMatchObject({
      count: 1,
    });
    expect(await stateOf(a, secret.id)).toMatchObject({ state: 'open', suggestedId: anna });
    expect(await stateOf(a, grouped.id)).toMatchObject({ state: 'open', groupId: g });
  });

  it('one’s own private faces come along with the family’s, in one action', async () => {
    const f = newFamily();
    const a = await f.person();
    const g = await seedGroup(a);
    const faces = [
      await lone(a, { group: g }),
      await lone(a, { group: g }, { visibility: 'private' }),
    ];
    const { asOf } = await list(a, '?rare=true');
    expect((await name(a, { group: `g:${g}`, asOf, name: 'Анна' })).count).toBe(2);
    expect(await events(a, 'face.')).toHaveLength(1);
    expect(await touched(a, faces)).toEqual(photosOf(faces));
  });
});

describe('refusing', () => {
  /** Anna, whose face everybody knows, and `n` faces suggested to be her, placed by the job. */
  async function suggestion(who: Person, n: number) {
    const anna = await seedPerson(who, 'Анна');
    await lone(who, { person: anna, vector: vector(21) });
    const faces = [];
    for (let i = 0; i < n; i++) faces.push(await lone(who, { vector: vector(21, NOISE) }));
    await inFamily(who, (trx) =>
      trx.updateTable('person').set({ facesStale: true }).where('id', '=', anna).execute(),
    );
    await group(who);
    for (const { id } of faces) {
      expect(await stateOf(who, id)).toMatchObject({ suggestedId: anna });
    }
    return { anna, faces };
  }

  it('a suggestion becomes one nameless group, named next by the key and asOf answered', async () => {
    const a = await newFamily().person();
    const { anna, faces } = await suggestion(a, 3);
    const secret = await lone(a, { suggested: anna }, { visibility: 'private' });
    const { asOf } = await list(a);
    const answer = await refuse(a, { group: `p:${anna}`, asOf, personId: anna });
    expect(answer).toEqual({
      ...{ actionId: expect.any(String), count: 4, person: { id: anna, name: 'Анна' } },
      ...{ key: expect.stringMatching(/^g:/), asOf: expect.any(String) },
    });
    const all = [...faces, secret];
    for (const { id } of all) {
      expect(await stateOf(a, id)).toMatchObject({
        ...{ state: 'open', suggestedId: null, groupId: answer.key!.slice(2) },
      });
      expect(await refusedFor(a, id)).toEqual([anna]);
    }
    expect(await touched(a, all)).toEqual(photosOf(all));
    expect(await events(a, 'face.')).toMatchObject([
      { action: 'face.refuse', targetId: answer.actionId, params: { personId: anna } },
    ]);
    // The job leaves them as they are, and does not suggest her again.
    await group(a);
    expect((await list(a)).groups).toMatchObject([{ key: answer.key, person: null, count: 4 }]);
    // One like them that comes now is not named with them.
    const late = await lone(a, { vector: vector(21, NOISE), group: answer.key!.slice(2) });
    const named = await name(a, { group: answer.key, asOf: answer.asOf, name: 'Борис' });
    expect(named.count).toBe(4);
    expect(await stateOf(a, late.id)).toMatchObject({ state: 'open' });
  });

  it('the new group is the family’s when any of its faces is, else only its owner’s', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const groupOf = (key: string | null) =>
      inFamily(a, (trx) =>
        trx
          .selectFrom('faceGroup')
          .select(['ownerId', 'size', 'stale', 'vector'])
          .where('id', '=', key!.slice(2))
          .executeTakeFirstOrThrow(),
      );
    const answers = [];
    for (const [person, sharedToo] of [
      ['Анна', true],
      ['Борис', false],
    ] as const) {
      const id = await seedPerson(a, person);
      if (sharedToo) await lones(a, 2, { suggested: id });
      await lone(a, { suggested: id, vector: vector(5) }, { visibility: 'private' });
      const { asOf } = await list(a);
      answers.push(await refuse(a, { group: `p:${id}`, asOf, personId: id }));
    }
    const [mixed, own] = [await groupOf(answers[0].key), await groupOf(answers[1].key)];
    // The family's average is made of family photos only.
    expect(mixed).toMatchObject({ ownerId: null, size: 2, stale: false });
    expect(own).toMatchObject({ ownerId: a.ctx.userId, size: 1 });
    expect(own.vector.equals(mixed.vector)).toBe(false);
    expect((await list(b, '?rare=true')).groups).toMatchObject([{ key: answers[0].key, count: 2 }]);
  });

  it('`except`: they keep their suggestion', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const [one, kept] = await lones(a, 2, { suggested: anna });
    const { asOf } = await list(a);
    const body = { group: `p:${anna}`, asOf, except: [kept.id], personId: anna };
    expect((await refuse(a, body)).count).toBe(1);
    expect(await refusedFor(a, one.id)).toEqual([anna]);
    expect(await refusedFor(a, kept.id)).toEqual([]);
    expect(await stateOf(a, kept.id)).toMatchObject({ suggestedId: anna });
    expect(await touched(a, [kept])).toEqual([]);
  });

  it('by `faceIds`: the name or the suggestion goes, and the face waits for the job', async () => {
    const a = await newFamily().person();
    const [anna, boris] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
    const named = await lone(a, { person: anna });
    const suggested = await lone(a, { suggested: anna });
    const other = await lone(a, { person: boris });
    const drawn = await lone(a, { person: anna, drawn: true, pictureKey: 'made' });
    const all = [named, suggested, other, drawn];
    const answer = await refuse(a, { faceIds: ids(all), personId: anna });
    expect(answer).toMatchObject({ count: 3, person: { id: anna }, key: null, asOf: null });
    for (const { id } of [named, suggested, drawn]) {
      expect(await stateOf(a, id)).toEqual({
        ...{ state: 'open', personId: null, namedBy: null, groupId: null },
        ...{ suggestedId: null, similarity: null, placedAt: null },
      });
      expect(await refusedFor(a, id)).toEqual([anna]);
    }
    // Somebody else's name is not touched.
    expect(await stateOf(a, other.id)).toMatchObject({ state: 'named', personId: boris });
    expect(await stalePeople(a)).toEqual([anna]);
    // "Another person": refused first, named after. A drawn frame has no group of its own.
    await group(a);
    expect(await stateOf(a, drawn.id)).toMatchObject({ groupId: null, placedAt: null });
    expect((await name(a, { faceIds: [drawn.id], personId: boris })).count).toBe(1);
  });
});

describe('deleting', () => {
  it('takes a group off everywhere, for good', async () => {
    const a = await newFamily().person();
    const g = await seedGroup(a);
    const faces = await lones(a, 3, { group: g });
    const { asOf } = await list(a);
    const answer = (await a.post('/faces/delete', { group: `g:${g}`, asOf }).expect(200)).body;
    expect(answer).toEqual({ actionId: expect.any(String), count: 3, person: null });
    expect(await list(a)).toMatchObject({ groups: [], total: 0, waiting: 0 });
    const photo = await a.get(`/assets/${faces[0].assetId}/faces`).expect(200);
    expect((photo.body as PhotoFaces).faces).toEqual([]);
    await a.get(`/faces/${faces[0].id}/picture`).expect(404);
    expect(await touched(a, faces)).toEqual(photosOf(faces));
    expect(await staleGroups(a)).toEqual([g]);
    expect(await events(a, 'face.')).toMatchObject([{ action: 'face.delete' }]);
  });

  it('a named one leaves its person’s photos; a drawn one is kept as deleted', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const faces = [await lone(a, { person: anna }), await lone(a, { person: anna, drawn: true })];
    await a.post('/faces/delete', { faceIds: ids(faces) }).expect(200);
    for (const { id } of faces) {
      expect(await stateOf(a, id)).toMatchObject({ state: 'deleted', personId: null });
    }
    expect((await a.get(`/people/${anna}`)).body).toMatchObject({ photoCount: 0, faceId: null });
    expect(await stalePeople(a)).toEqual([anna]);
    const res = await a.post('/faces/delete', { faceIds: ids(faces) });
    expect([res.status, res.body]).toEqual([409, FACES_GONE]);
  });

  it('stays deleted when another model looks', async () => {
    const a = await newFamily().person();
    const p = await kit.upload(a, 'exif-orient6.jpg');
    await app.get(ProcessBlob).run({ familyId: a.ctx.familyId, blobId: p.blobId });
    const box = { x: 0.3, y: 0.3, w: 0.2, h: 0.2 };
    engine.faces = [{ box, score: 0.9, vector: vector(1) } as (typeof engine.faces)[number]];
    const look = async () => {
      await inFamily(a, (trx) =>
        trx
          .updateTable('blob')
          .set({ facesStatus: 'pending', facesRequestedAt: new Date() })
          .where('id', '=', p.blobId)
          .execute(),
      );
      await app.get(FindFaces).run({ familyId: a.ctx.familyId, blobId: p.blobId });
      return ((await a.get(`/assets/${p.id}/faces`).expect(200)).body as PhotoFaces).faces;
    };
    const [found] = await look();
    await a.post('/faces/delete', { faceIds: [found.id] }).expect(200);
    engine.faces = [{ ...engine.faces[0], vector: vector(2) }];
    expect(await look()).toEqual([]);
  });
});

describe('drawing', () => {
  const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };

  it('is named at once, and its picture is asked for', async () => {
    const a = await newFamily().person();
    const { id: assetId } = await seed(a);
    const { actionId, ...face } = await mark(a, assetId, { ...box, name: 'Анна' });
    const [anna] = await people(a);
    expect(face).toEqual({
      ...{ id: expect.any(String), assetId, pictureVersion: 0, ...box, state: 'named' },
      ...{ person: { id: anna.id, name: 'Анна' }, canName: true, canDelete: true },
    });
    expect(((await a.get(`/assets/${assetId}/faces`)).body as PhotoFaces).faces).toEqual([face]);
    const row = await inFamily(a, (trx) =>
      trx.selectFrom('face').selectAll().where('id', '=', face.id).executeTakeFirstOrThrow(),
    );
    expect(row).toMatchObject({
      ...{ source: 'drawn', createdBy: a.ctx.userId, namedBy: a.ctx.userId, blobFaceId: null },
    });
    expect(await jobsOf(a, CROP_FACE)).toEqual([{ familyId: a.ctx.familyId, faceId: face.id }]);
    expect(await events(a, 'face.')).toMatchObject([
      {
        ...{ action: 'face.mark', targetId: actionId },
        params: { personId: anna.id, assetIds: [assetId] },
      },
    ]);
  });

  it('refuses a place that is not one, and a photo that is not there', async () => {
    const a = await newFamily().person();
    const { id } = await seed(a);
    for (const [wrong, field] of [
      [{ x: -0.1 }, 'x'],
      [{ y: 1.1 }, 'y'],
      [{ x: '0.1' }, 'x'],
      [{ y: undefined }, 'y'],
      [{ w: 0.019 }, 'w'],
      [{ h: 0.019 }, 'h'],
      [{ x: 0.8 }, 'w'],
      [{ y: 0.7 }, 'h'],
      [{ name: '' }, 'name'],
    ] as const) {
      const res = await a.post(`/assets/${id}/faces`, { ...box, name: 'Анна', ...wrong });
      expect([res.status, res.body], JSON.stringify(wrong)).toEqual([400, invalid(field)]);
    }
    // To the very edges, whatever adding fractions makes of it.
    await mark(a, id, { x: 0.7, y: 0.1, w: 0.30000000000000004, h: 0.9, name: 'Анна' });
    for (const gone of [
      (await seed(a, { kind: 'video' })).id,
      (await seed(a, { kind: 'document' })).id,
      (await seed(a, { deleted: true })).id,
      'no-uuid',
    ]) {
      const res = await a.post(`/assets/${gone}/faces`, { ...box, name: 'Борис' });
      expect([res.status, res.body]).toEqual([404, NOT_FOUND]);
    }
    expect((await people(a)).map((p) => p.name)).toEqual(['Анна']);
  });
});

describe('what cannot be read', () => {
  it('is INVALID_REQUEST with the field', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const { id } = await lone(a);
    const g = `g:${await seedGroup(a)}`;
    const asOf = new Date().toISOString();
    const who = { personId: anna };
    for (const [route, body, field] of [
      ['name', who, 'faceIds'],
      ['name', { ...who, faceIds: [] }, 'faceIds'],
      ['name', { ...who, faceIds: ['x'] }, 'faceIds'],
      ['name', { ...who, faceIds: Array(501).fill(id) }, 'faceIds'],
      ['name', { ...who, faceIds: [id], group: g, asOf }, 'group'],
      ['name', { ...who, group: 'x', asOf }, 'group'],
      ['name', { ...who, group: g }, 'asOf'],
      ['name', { ...who, group: g, asOf: 'yesterday' }, 'asOf'],
      ['name', { ...who, group: g, asOf, except: [1] }, 'except'],
      ['name', { ...who, group: g, asOf, except: Array(501).fill(id) }, 'except'],
      ['name', { faceIds: [id] }, 'name'],
      ['name', { faceIds: [id], name: ' ' }, 'name'],
      ['name', { faceIds: [id], name: 'я'.repeat(201) }, 'name'],
      ['name', { faceIds: [id], personId: 'x' }, 'personId'],
      ['name', { faceIds: [id], personId: anna, name: 'Анна' }, 'name'],
      ['refuse', { faceIds: [id] }, 'personId'],
      ['refuse', { ...who, group: g, asOf }, 'group'],
      ['refuse', { ...who, group: `p:${id}`, asOf }, 'group'],
      ['delete', {}, 'faceIds'],
    ] as const) {
      const res = await a.post(`/faces/${route}`, body);
      expect([res.status, res.body], JSON.stringify(body).slice(0, 200)).toEqual([
        400,
        invalid(field),
      ]);
    }
    expect(await stateOf(a, id)).toMatchObject({ state: 'open' });
    expect(await people(a)).toHaveLength(1);
  });
});
