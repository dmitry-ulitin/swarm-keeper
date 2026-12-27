import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
import { GROUP_FACES } from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import type { FaceAnswer, MarkedFace, RefuseAnswer } from './answers.service.js';
import { GroupFaces } from './group-faces.js';
import type { FaceGroupPage } from './groups.service.js';
import { FakeEngine, faceKit } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = faceKit(() => ({ app, db, auth }));
const { newFamily, seed, seedGroup, seedPerson, vector, inFamily } = kit;
const { lone, touched, stateOf, refusedFor, jobsOf, events } = kit;

beforeAll(async () => {
  ({ app, db, auth } = await kit.startFacesApp({ engine: new FakeEngine() }));
});
afterAll(() => app.close());

const NOT_FOUND = { code: 'NOT_FOUND', params: {} };
const PLACED = new Date('2026-05-01T10:00:00Z');
const asOf = PLACED.toISOString();
const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };

const answer = async (who: Person, route: 'name' | 'refuse' | 'delete', body: object) =>
  (await who.post(`/faces/${route}`, body).expect(200)).body as FaceAnswer;
const undo = (who: Person, id: string) => who.post(`/faces/actions/${id}/undo`);
const undone = (who: Person, { actionId }: { actionId: string }) => undo(who, actionId).expect(204);
const hasPerson = async (who: Person, id: string) =>
  (await who.get(`/people/${id}`)).status === 200;
const group = (who: Person) => app.get(GroupFaces).run({ familyId: who.ctx.familyId });
const list = async (who: Person) =>
  (await who.get('/faces/groups?rare=true').expect(200)).body as FaceGroupPage;

describe('undo', () => {
  it('of a naming: the group is as it was, and the card it made is gone', async () => {
    const a = await newFamily().person();
    const g = await seedGroup(a);
    const faces = [];
    for (let i = 0; i < 3; i++) faces.push(await lone(a, { group: g, placedAt: PLACED }));
    const before = await Promise.all(faces.map((f) => stateOf(a, f.id)));
    const body = { group: `g:${g}`, asOf, name: 'Анна', except: [faces[2].id] };
    const named = await answer(a, 'name', body);
    const personId = named.person!.id;
    await undone(a, named);
    expect(await Promise.all(faces.map((f) => stateOf(a, f.id)))).toEqual(before);
    expect(await refusedFor(a, faces[2].id)).toEqual([]);
    expect(await hasPerson(a, personId)).toBe(false);
    expect(await events(a, 'person.')).toMatchObject([
      { action: 'person.create' },
      { action: 'person.delete', targetId: personId },
    ]);
    const tombstones = await inFamily(a, (trx) =>
      trx.selectFrom('tombstone').select('entityId').where('entityType', '=', 'person').execute(),
    );
    expect(tombstones).toEqual([{ entityId: personId }]);
    const [, event] = await events(a, 'face.');
    expect(event).toMatchObject({
      ...{ actorId: a.ctx.userId, action: 'face.undo', targetType: 'face_action' },
      ...{ targetId: named.actionId, params: { personId } },
    });
    expect((event.params as { assetIds: string[] }).assetIds).toHaveLength(3);
    expect(await jobsOf(a, GROUP_FACES)).toHaveLength(2);
    // The row the page brings back can be answered again, with what the page knows.
    expect((await answer(a, 'name', { ...body, name: 'Борис' })).count).toBe(2);
  });

  it('of a confirmed suggestion: it is suggested again, and the averages are made again', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const { id } = await lone(a, { suggested: anna, placedAt: PLACED });
    const named = await answer(a, 'name', { faceIds: [id], personId: anna });
    await inFamily(a, (trx) => trx.updateTable('person').set({ facesStale: false }).execute());
    await undone(a, named);
    expect(await stateOf(a, id)).toMatchObject({
      ...{ state: 'open', personId: null, namedBy: null, suggestedId: anna, placedAt: PLACED },
    });
    expect(await hasPerson(a, anna)).toBe(true);
    const { facesStale } = await inFamily(a, (trx) =>
      trx.selectFrom('person').select('facesStale').executeTakeFirstOrThrow(),
    );
    expect(facesStale).toBe(true);
  });

  it('of a refusal: the suggestion or the name is back, and the person may be suggested', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const anna = await seedPerson(a, 'Анна');
    const suggested = await lone(a, { suggested: anna, placedAt: PLACED });
    const refused = (await answer(a, 'refuse', {
      ...{ group: `p:${anna}`, asOf, personId: anna },
    })) as RefuseAnswer;
    await undone(a, refused);
    expect(await stateOf(a, suggested.id)).toMatchObject({ suggestedId: anna, groupId: null });
    expect(await refusedFor(a, suggested.id)).toEqual([]);
    // The group made for the answer goes with the next grouping.
    await group(a);
    const groups = await inFamily(a, (trx) => trx.selectFrom('faceGroup').select('id').execute());
    expect(groups.map((g) => `g:${g.id}`)).not.toContain(refused.key);

    const named = await lone(a);
    await answer(b, 'name', { faceIds: [named.id], personId: anna });
    const off = await answer(a, 'refuse', { faceIds: [named.id], personId: anna });
    // Placed by the job meanwhile: that is nobody's change.
    await group(a);
    expect(await stateOf(a, named.id)).toMatchObject({ state: 'open' });
    await undone(a, off);
    expect(await stateOf(a, named.id)).toMatchObject({
      ...{ state: 'named', personId: anna, namedBy: b.ctx.userId },
      ...{ groupId: null, suggestedId: null },
    });
  });

  it('of a refusal keeps the one that was there before', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const { id } = await lone(a);
    await answer(a, 'name', { faceIds: [id], personId: anna });
    await answer(a, 'refuse', { faceIds: [id], personId: anna });
    await answer(a, 'name', { faceIds: [id], personId: anna });
    await undone(a, await answer(a, 'refuse', { faceIds: [id], personId: anna }));
    expect(await stateOf(a, id)).toMatchObject({ state: 'named', personId: anna });
    expect(await refusedFor(a, id)).toEqual([anna]);
  });

  it('of a deletion: found and drawn ones are back as they were', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const g = await seedGroup(a);
    const faces = [
      await lone(a, { group: g }),
      await lone(a, { suggested: anna }),
      await lone(a, { person: anna }),
      await lone(a, { person: anna, drawn: true, pictureKey: 'made' }),
    ];
    const before = await Promise.all(faces.map((f) => stateOf(a, f.id)));
    const deleted = await answer(a, 'delete', { faceIds: faces.map((f) => f.id) });
    await inFamily(a, (trx) =>
      sql`update asset set updated_at = '2020-01-01T00:00:00Z'`.execute(trx),
    );
    await undone(a, deleted);
    expect(await Promise.all(faces.map((f) => stateOf(a, f.id)))).toEqual(before);
    expect(await touched(a, faces)).toHaveLength(4);
    await a.get(`/faces/${faces[3].id}/picture`).expect(302);
  });

  it('of a mark: the frame is gone, its picture parked, and the card it made too', async () => {
    const a = await newFamily().person();
    const { id: assetId } = await seed(a);
    const marked = (await a.post(`/assets/${assetId}/faces`, { ...box, name: 'Анна' }).expect(201))
      .body as MarkedFace;
    await inFamily(a, (trx) =>
      trx.updateTable('face').set({ pictureKey: 'made' }).where('id', '=', marked.id).execute(),
    );
    await undone(a, marked);
    expect(await stateOf(a, marked.id)).toBeUndefined();
    const parked = await inFamily(a, (trx) =>
      trx.selectFrom('orphanObject').select('storageKey').execute(),
    );
    expect(parked).toEqual([{ storageKey: 'made' }]);
    expect(await hasPerson(a, marked.person!.id)).toBe(false);
  });

  it('leaves faces somebody changed since, and those one no longer sees', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const [anna, boris] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
    const faces = [];
    for (let i = 0; i < 4; i++) faces.push(await lone(b));
    const named = await answer(a, 'name', { faceIds: faces.map((x) => x.id), personId: anna });
    await answer(b, 'refuse', { faceIds: [faces[0].id], personId: anna });
    await answer(b, 'name', { faceIds: [faces[0].id], personId: boris });
    await answer(b, 'delete', { faceIds: [faces[1].id] });
    await b.post('/assets/visibility', { ids: [faces[2].assetId], visibility: 'private' });
    await undone(a, named);
    expect(await stateOf(a, faces[0].id)).toMatchObject({ state: 'named', personId: boris });
    expect(await stateOf(a, faces[1].id)).toMatchObject({ state: 'deleted' });
    expect(await stateOf(a, faces[2].id)).toMatchObject({ state: 'named', personId: anna });
    expect(await stateOf(a, faces[3].id)).toMatchObject({ state: 'open', personId: null });
    const { params } = (await events(a, 'face.undo'))[0];
    expect(params).toEqual({ personId: anna, assetIds: [faces[3].assetId] });
  });

  it('leaves a face somebody refused since, though it is open as the answer left it', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const anna = await seedPerson(a, 'Анна');
    // Anna is known from a photo, so the job suggests her.
    await lone(a, { person: anna, vector: vector(41) });
    const stale = () =>
      inFamily(a, (trx) =>
        trx.updateTable('person').set({ facesStale: true }).where('id', '=', anna).execute(),
      );
    await stale();
    const out = await lone(a, { vector: vector(41, 0.5) });
    const other = await lone(a, { vector: vector(41, 0.5) });
    await group(a);
    const named = await answer(a, 'name', {
      ...{ group: `p:${anna}`, asOf: new Date().toISOString(), name: 'Борис' },
      except: [out.id],
    });
    await group(a);
    expect(await stateOf(a, out.id)).toMatchObject({ state: 'open', suggestedId: anna });
    await answer(b, 'refuse', { faceIds: [out.id], personId: anna });
    await undone(a, named);
    expect(await stateOf(a, out.id)).toMatchObject({ state: 'open', suggestedId: null });
    expect(await refusedFor(a, out.id)).toContain(anna);
    // The other one nobody touched.
    expect(await stateOf(a, other.id)).toMatchObject({ state: 'open', suggestedId: anna });
    await stale();
    await group(a);
    expect(await stateOf(a, out.id)).toMatchObject({ suggestedId: null });
  });

  it('leaves a face named and refused again since: the last "not them" stays', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const anna = await seedPerson(a, 'Анна');
    const { id } = await lone(a, { person: anna });
    const body = { faceIds: [id], personId: anna };
    const refused = await answer(a, 'refuse', body);
    await answer(b, 'name', body);
    await answer(b, 'refuse', body);
    await undone(a, refused);
    expect(await stateOf(a, id)).toMatchObject({ state: 'open', personId: null });
    expect(await refusedFor(a, id)).toEqual([anna]);
  });

  it('two answers about one face, undone from the last to the first, leave nothing', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const { id } = await lone(a, { person: anna });
    const before = await stateOf(a, id);
    const body = { faceIds: [id], personId: anna };
    const first = await answer(a, 'refuse', body);
    const between = await stateOf(a, id);
    const second = await answer(a, 'name', { faceIds: [id], name: 'Борис' });
    await undone(a, second);
    expect(await stateOf(a, id)).toEqual(between);
    expect(await refusedFor(a, id)).toEqual([anna]);
    await undone(a, first);
    expect(await stateOf(a, id)).toEqual(before);
    expect(await refusedFor(a, id)).toEqual([]);
  });

  it('an answer between two others, undone first, still counts as one', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const [anna, boris] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
    const { id } = await lone(a, { person: anna });
    const first = await answer(a, 'refuse', { faceIds: [id], personId: anna });
    await answer(b, 'name', { faceIds: [id], personId: anna });
    const second = await answer(b, 'refuse', { faceIds: [id], personId: anna });
    const third = await answer(b, 'name', { faceIds: [id], personId: boris });
    // The face is as the third one left it, so this takes nothing back of it.
    await undone(b, second);
    await undone(b, third);
    await undone(a, first);
    expect(await stateOf(a, id)).toMatchObject({ state: 'open', personId: null });
    expect(await refusedFor(a, id)).toEqual([anna]);
  });

  it('never suggests again somebody who stays refused', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    const { id } = await lone(a, { suggested: anna });
    const deleted = await answer(a, 'delete', { faceIds: [id] });
    await inFamily(a, (trx) =>
      trx
        .insertInto('faceRefusal')
        .values({ familyId: a.ctx.familyId, faceId: id, personId: anna })
        .execute(),
    );
    await undone(a, deleted);
    expect(await stateOf(a, id)).toMatchObject({
      ...{ state: 'open', suggestedId: null, placedAt: null },
    });
  });

  it('a group or a person gone since: the face waits for the job', async () => {
    const a = await newFamily().person('admin');
    const [anna, boris] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
    const g = await seedGroup(a);
    const grouped = await lone(a, { group: g, vector: vector(31) });
    const [named, suggested] = [
      await lone(a, { person: boris, vector: vector(32) }),
      await lone(a, { suggested: boris, vector: vector(33) }),
    ];
    const first = await answer(a, 'name', { faceIds: [grouped.id], personId: anna });
    const second = await answer(a, 'delete', { faceIds: [named.id, suggested.id] });
    // Nobody is left in the group: the job takes it away.
    await group(a);
    await a.del(`/people/${boris}`).expect(204);
    await undone(a, first);
    await undone(a, second);
    for (const { id } of [grouped, named, suggested]) {
      expect(await stateOf(a, id)).toEqual({
        ...{ state: 'open', personId: null, namedBy: null, groupId: null },
        ...{ suggestedId: null, similarity: null, placedAt: null },
      });
    }
    await group(a);
    expect((await list(a)).total).toBe(3);
  });

  it('a photo shown to the family since: nothing private comes back with its faces', async () => {
    const a = await newFamily().person();
    const own = await seedGroup(a, a.ctx.userId);
    // Known from this private photo alone, so the family must not see them suggested.
    const secret = await seedPerson(a, 'Анна');
    const hidden = { visibility: 'private' } as const;
    const shown = [
      await lone(a, { group: own }, hidden),
      await lone(a, { suggested: secret }, hidden),
    ];
    const still = await lone(a, { group: own }, hidden);
    const all = [...shown, still].map((f) => f.id);
    const deleted = await answer(a, 'delete', { faceIds: all });
    const photos = shown.map((f) => f.assetId);
    await a.post('/assets/visibility', { ids: photos, visibility: 'family' }).expect(200);
    await undone(a, deleted);
    for (const { id } of shown) {
      expect(await stateOf(a, id)).toMatchObject({
        ...{ state: 'open', groupId: null, suggestedId: null, placedAt: null },
      });
    }
    expect(await stateOf(a, still.id)).toMatchObject({ groupId: own });
  });

  it('keeps the card it made once somebody used or changed it', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person('admin')];
    const uses: [string, (personId: string) => Promise<unknown>][] = [
      ['a date', (id) => b.patch(`/people/${id}`, { birthDate: '1921' }).expect(200)],
      ['an account', (id) => b.put(`/people/${id}/account`, { userId: a.ctx.userId }).expect(200)],
      [
        'a document',
        async (id) => {
          const doc = await seed(b, { kind: 'document' });
          await inFamily(b, (trx) =>
            trx
              .insertInto('assetPerson')
              .values({ familyId: b.ctx.familyId, assetId: doc.id, personId: id })
              .execute(),
          );
        },
      ],
      [
        'another face',
        async (id) =>
          answer(b, 'name', {
            faceIds: [(await lone(b, {}, { visibility: 'private' })).id],
            personId: id,
          }),
      ],
    ];
    for (const [what, use] of uses) {
      const { id } = await lone(a);
      const named = await answer(a, 'name', { faceIds: [id], name: what });
      await use(named.person!.id);
      await undone(a, named);
      expect(await stateOf(a, id), what).toMatchObject({ state: 'open' });
      expect(await hasPerson(a, named.person!.id), what).toBe(true);
    }
  });

  it('a mere suggestion does not keep the card; its face waits again', async () => {
    const a = await newFamily().person();
    const { id } = await lone(a);
    const named = await answer(a, 'name', { faceIds: [id], name: 'Анна' });
    const like = await lone(a, { suggested: named.person!.id });
    await undone(a, named);
    expect(await hasPerson(a, named.person!.id)).toBe(false);
    expect(await stateOf(a, like.id)).toMatchObject({ suggestedId: null, placedAt: null });
  });

  it('is once, one’s own, and within an hour', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person('owner')];
    const [anna] = [await seedPerson(a, 'Анна')];
    const nameOne = async () =>
      answer(a, 'name', { faceIds: [(await lone(a)).id], personId: anna });
    const first = await nameOne();
    const tooLate = await nameOne();
    await inFamily(a, (trx) =>
      sql`update face_action set created_at = now() - interval '61 minutes'
        where id = ${tooLate.actionId}`.execute(trx),
    );
    const stranger = await newFamily().person('owner');
    for (const [who, id] of [
      [b, first.actionId],
      [stranger, first.actionId],
      [a, tooLate.actionId],
      [a, 'no-uuid'],
    ] as const) {
      const res = await undo(who, id);
      expect([res.status, res.body]).toEqual([404, NOT_FOUND]);
    }
    const twice = await Promise.all([undo(a, first.actionId), undo(a, first.actionId)]);
    expect(twice.map((r) => r.status).sort()).toEqual([204, 404]);
    expect(await events(a, 'face.undo')).toHaveLength(1);
  });
});
