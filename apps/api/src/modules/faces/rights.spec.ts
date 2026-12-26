import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import type { FaceAnswer, MarkedFace } from './answers.service.js';
import { FakeEngine, faceKit } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = faceKit(() => ({ app, db, auth }));
const { newFamily, seed, seedGroup, seedPerson, lone, stateOf } = kit;

beforeAll(async () => {
  ({ app, db, auth } = await kit.startFacesApp({ engine: new FakeEngine() }));
});
afterAll(() => app.close());

const ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
const GONE = [409, { code: 'FACES_GONE', params: {} }];
const NOT_FOUND = [404, { code: 'NOT_FOUND', params: {} }];
const answered = async (request: ReturnType<Person['post']>) => {
  const { status, body } = await request;
  return [status, body as unknown];
};

/** Every answer, each on a face of its own on `owner`'s photo. */
async function answers(who: Person, owner: Person, visibility: 'family' | 'private') {
  const anna = await seedPerson(owner, `Анна ${Math.random()}`);
  const face = async (o = {}) => (await lone(owner, o, { visibility })).id;
  const { id: photo } = await seed(owner, { visibility });
  return {
    name: await answered(
      who.post('/faces/name', { faceIds: [await face()], name: `Новый ${Math.random()}` }),
    ),
    confirm: await answered(
      who.post('/faces/name', { faceIds: [await face({ suggested: anna })], personId: anna }),
    ),
    refuse: await answered(
      who.post('/faces/refuse', { faceIds: [await face({ person: anna })], personId: anna }),
    ),
    mark: await answered(who.post(`/assets/${photo}/faces`, { ...box, personId: anna })),
    delete: await answered(who.post('/faces/delete', { faceIds: [await face()] })),
  };
}
const statuses = (of: Record<string, unknown[]>) =>
  Object.fromEntries(Object.entries(of).map(([k, [status]]) => [k, status]));

describe.each(ROLES)('a %s', (role) => {
  const family = async () => {
    const f = newFamily();
    return { who: await f.person(role), other: await f.person() };
  };
  const all = { name: 200, confirm: 200, refuse: 200, mark: 201, delete: 200 };

  it('answers about faces on family photos; only a viewer deletes none', async () => {
    const { who, other } = await family();
    expect(statuses(await answers(who, other, 'family'))).toEqual({
      ...all,
      delete: role === 'viewer' ? 403 : 200,
    });
  });

  it('learns nothing of another’s private photo, and does everything on one’s own', async () => {
    const { who, other } = await family();
    expect(await answers(who, other, 'private')).toEqual({
      ...{ name: GONE, confirm: GONE, refuse: GONE, delete: GONE, mark: NOT_FOUND },
    });
    if (role === 'viewer') return;
    expect(statuses(await answers(who, who, 'private'))).toEqual(all);
  });

  it('takes back what they did', async () => {
    const { who, other } = await family();
    const { id } = await lone(other);
    const { actionId } = (await who.post('/faces/name', { faceIds: [id], name: 'Анна' })).body as {
      actionId: string;
    };
    await who.post(`/faces/actions/${actionId}/undo`).expect(204);
    expect(await stateOf(other, id)).toMatchObject({ state: 'open' });
  });

  it('of another family: nothing is there', async () => {
    const who = await newFamily().person(role);
    const other = await newFamily().person();
    expect(await answers(who, other, 'family')).toMatchObject({
      ...{ name: GONE, refuse: GONE, delete: GONE },
    });
    const { id } = await seed(other);
    expect(await answered(who.post(`/assets/${id}/faces`, { ...box, name: 'Анна' }))).toEqual(
      NOT_FOUND,
    );
  });
});

describe('a viewer', () => {
  it('makes a card by naming, not otherwise', async () => {
    const f = newFamily();
    const [viewer, a] = [await f.person('viewer'), await f.person()];
    const { id } = await lone(a);
    const { person } = (
      await viewer.post('/faces/name', { faceIds: [id], name: 'Баба Валя' }).expect(200)
    ).body as FaceAnswer;
    await a.get(`/people/${person!.id}`).expect(200);
    await viewer.post('/people', { name: 'Другой' }).expect(403);
  });

  it('deletes frames they drew and faces on photos of their own', async () => {
    const f = newFamily();
    const [viewer, a] = [await f.person('viewer'), await f.person()];
    const { id: photo } = await seed(a);
    const drawn = (
      await viewer.post(`/assets/${photo}/faces`, { ...box, name: 'Анна' }).expect(201)
    ).body as MarkedFace;
    expect(drawn).toMatchObject({ canName: true, canDelete: true });
    // From when they were a member, say.
    const own = [await lone(viewer), await lone(viewer, {}, { visibility: 'private' })];
    for (const id of [drawn.id, ...own.map((o) => o.id)]) {
      await viewer.post('/faces/delete', { faceIds: [id] }).expect(200);
      expect(await stateOf(a, id)).toMatchObject({ state: 'deleted' });
    }
  });

  it('one face they may not delete: nothing is', async () => {
    const f = newFamily();
    const [viewer, a] = [await f.person('viewer'), await f.person()];
    const g = await seedGroup(a);
    const own = await lone(viewer, { group: g });
    const theirs = await lone(a, { group: g });
    const asOf = new Date().toISOString();
    for (const target of [{ group: `g:${g}`, asOf }, { faceIds: [own.id, theirs.id] }]) {
      const res = await viewer.post('/faces/delete', target);
      expect([res.status, res.body]).toEqual([
        403,
        { code: 'FORBIDDEN', params: { id: theirs.id } },
      ]);
    }
    for (const { id } of [own, theirs]) expect(await stateOf(a, id)).toMatchObject({ groupId: g });
    // Taken out of the group, it is not asked about; one they do not see says nothing.
    const secret = await lone(a, { group: g }, { visibility: 'private' });
    const res = await viewer.post('/faces/delete', {
      ...{ group: `g:${g}`, asOf: new Date().toISOString() },
      except: [theirs.id],
    });
    expect([res.status, (res.body as FaceAnswer).count]).toEqual([200, 1]);
    expect(await stateOf(a, secret.id)).toMatchObject({ state: 'open' });
  });
});
