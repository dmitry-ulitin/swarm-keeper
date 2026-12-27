import type { INestApplication } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type DB, type Database, FamilyDb } from '../../database/index.js';
import { spreadFaces } from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import type { PersonCard, PersonSummary } from '../people/index.js';
import type { PhotoFaces } from './faces.service.js';
import { GroupFaces } from './group-faces.js';
import type { FaceGroupPage, FaceRef } from './groups.service.js';
import { FakeEngine, type FaceSeed, faceKit } from './testing.js';

// What anyone sees of faces depends only on the photos they see. Never skip these.

let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = faceKit(() => ({ app, db, auth }));
const { newFamily, seed, seedFace, seedPerson, vector } = kit;

beforeAll(async () => {
  ({ app, db, auth } = await kit.startFacesApp({ engine: new FakeEngine() }));
});
afterAll(() => app.close());

/** Two of one person are alike by 0.8. */
const NOISE = 0.5;
const [ANNA, BORIS, STRANGER, PASSER_BY] = [11, 12, 13, 14];

const inFamily = <T>(who: Person, fn: (trx: Transaction<DB>) => Promise<T>) =>
  app.get(FamilyDb).run(who.ctx, fn);
const group = (who: Person) => app.get(GroupFaces).run({ familyId: who.ctx.familyId });
const show = (who: Person, id: string, visibility: 'private' | 'family') =>
  who.post('/assets/visibility', { ids: [id], visibility }).expect(200);

let x = 0;
/** A face of somebody, beside the others on the photo. */
const face = (who: Person, assetId: string, of: number, o: FaceSeed = {}) => {
  x = (x + 0.05) % 0.6;
  const box = o.box ?? { x, y: 0.1, w: 0.2, h: 0.2 };
  return seedFace(who, assetId, { ...o, box, vector: vector(of, NOISE) });
};

/** Everything the reads answer to `who`, and that no vector is in it. */
async function seen(who: Person) {
  const get = async (path: string) => {
    const { body } = await who.get(path).expect(200);
    expect(JSON.stringify(body)).not.toContain('vector');
    return body as unknown;
  };
  const lists = {
    groups: (await get('/faces/groups')) as FaceGroupPage,
    rare: (await get('/faces/groups?rare=true')) as FaceGroupPage,
  };
  const opened: Record<string, unknown> = {};
  for (const { key } of [...lists.groups.groups, ...lists.rare.groups]) {
    opened[key] = await get(`/faces/groups/${key}/faces`);
  }
  const { people } = (await get('/people')) as { people: PersonSummary[] };
  const cards = [];
  for (const { id } of people) cards.push((await get(`/people/${id}`)) as PersonCard);
  return { ...lists, opened, people, cards };
}
const named = (view: Awaited<ReturnType<typeof seen>>, id: string) =>
  view.cards.find((c) => c.id === id)!;

/**
 * A family in which Anna is named and suggested, and a stranger has a group, on family photos;
 * and the others who look: a member, a viewer, an admin and an owner.
 */
async function household() {
  const f = newFamily();
  const a = await f.person();
  const others = {
    member: await f.person(),
    viewer: await f.person('viewer'),
    admin: await f.person('admin'),
    owner: await f.person('owner'),
  };
  const [anna, boris] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
  const photos = [];
  for (let i = 0; i < 4; i++) photos.push(await seed(a));
  await face(a, photos[0].id, ANNA, { person: anna });
  await face(a, photos[1].id, ANNA);
  for (const { id } of photos.slice(1)) await face(a, id, STRANGER);
  await stale(a, [anna]);
  await group(a);
  return { f, a, others, anna, boris };
}
/** As after an answer: their averages are to be made. */
const stale = (who: Person, ids: string[]) =>
  inFamily(who, (trx) =>
    trx.updateTable('person').set({ facesStale: true }).where('id', 'in', ids).execute(),
  );

/** A's private photo: Anna and Boris named, one like Anna, one of the stranger, one of nobody. */
async function secretPhoto(a: Person, anna: string, boris: string) {
  const photo = await seed(a, { visibility: 'private' });
  // The best faces there are: they would show first wherever they counted.
  const large = { box: { x: 0, y: 0, w: 0.9, h: 0.9 }, score: 1 };
  const faces = {
    anna: await face(a, photo.id, ANNA, { ...large, person: anna }),
    boris: await face(a, photo.id, BORIS, { ...large, person: boris }),
    likeAnna: await face(a, photo.id, ANNA, large),
    stranger: await face(a, photo.id, STRANGER, large),
    passerBy: await face(a, photo.id, PASSER_BY, large),
  };
  await inFamily(a, (trx) =>
    trx.updateTable('person').set({ faceId: faces.anna }).where('id', '=', anna).execute(),
  );
  await stale(a, [anna, boris]);
  return { ...photo, faces };
}

describe('a private photo', () => {
  let home: Awaited<ReturnType<typeof household>>;
  let before: Record<string, Awaited<ReturnType<typeof seen>>>;
  let secret: Awaited<ReturnType<typeof secretPhoto>>;

  const everyone = async () => {
    const views: typeof before = {};
    for (const [role, who] of Object.entries(home.others)) views[role] = await seen(who);
    return views;
  };

  beforeEach(async () => {
    home = await household();
    before = await everyone();
    secret = await secretPhoto(home.a, home.anna, home.boris);
  });

  it('is nowhere for a member, a viewer, an admin and an owner, before and after grouping', async () => {
    const { a, anna, boris } = home;
    // Without the photo there is something to see, so that equal does not mean empty.
    expect(before['viewer'].groups).toMatchObject({
      groups: [
        { key: `p:${anna}`, count: 1 },
        { person: null, count: 3 },
      ],
      ...{ total: 2, rare: 0, waiting: 0 },
    });
    expect(named(before['viewer'], anna)).toMatchObject({ photoCount: 1, suggestedCount: 1 });

    expect(await everyone()).toEqual(before);
    expect((await seen(a)).groups.waiting).toBe(1);
    await group(a);
    // Another one of A's that nobody looked at yet.
    await seed(a, { visibility: 'private' });
    expect(await everyone()).toEqual(before);

    // The owner of the photo sees all of it.
    const mine = await seen(a);
    expect(mine.groups).toMatchObject({
      groups: [
        { key: `p:${anna}`, count: 2 },
        { person: null, count: 4 },
      ],
      ...{ total: 2, rare: 1, waiting: 1 },
    });
    expect(mine.groups.groups[0].faces[0].id).toBe(secret.faces.likeAnna);
    expect(named(mine, anna)).toMatchObject({
      ...{ photoCount: 2, suggestedCount: 2, faceId: secret.faces.anna },
    });
    expect(named(mine, boris)).toMatchObject({ photoCount: 1, faceId: secret.faces.boris });
  });

  it('its faces, their pictures and a group only its owner has are NOT_FOUND', async () => {
    const { a, others } = home;
    await group(a);
    const [own] = (await seen(a)).rare.groups;
    expect(own.faces.map((f) => f.id)).toEqual([secret.faces.passerBy]);
    const paths = [
      `/assets/${secret.id}/faces`,
      ...Object.values(secret.faces).map((id) => `/faces/${id}/picture`),
      `/faces/groups/${own.key}/faces`,
    ];
    for (const path of paths) {
      expect([200, 302], path).toContain((await a.get(path)).status);
      for (const [role, who] of Object.entries(others)) {
        const res = await who.get(path);
        expect([res.status, res.body], `${role} ${path}`).toEqual([
          404,
          { code: 'NOT_FOUND', params: {} },
        ]);
      }
    }
  });

  it('shown to the family it is everywhere, and nowhere once it is private again', async () => {
    const { a, others, anna, boris } = home;
    await group(a);
    await show(a, secret.id, 'family');
    await group(a);
    for (const who of Object.values(others)) {
      const view = await seen(who);
      expect(view.groups).toMatchObject({
        groups: [{ key: `p:${anna}`, count: 2 }, { count: 4 }],
        ...{ total: 2, rare: 1 },
      });
      expect(named(view, anna)).toMatchObject({
        ...{ photoCount: 2, suggestedCount: 2, faceId: secret.faces.anna },
      });
      expect(named(view, boris)).toMatchObject({ photoCount: 1, faceId: secret.faces.boris });
      const { faces } = (await who.get(`/assets/${secret.id}/faces`).expect(200))
        .body as PhotoFaces;
      expect(faces.map((f) => f.person?.name ?? null).sort()).toEqual(
        ['Анна', 'Анна', 'Борис', null, null].sort(),
      );
      await who.get(`/faces/${secret.faces.boris}/picture`).expect(302);
    }
    await show(a, secret.id, 'private');
    // At once, not when the faces are grouped again.
    for (const [role, view] of Object.entries(await everyone())) {
      expect(view.people, role).toEqual(before[role].people);
      const shown = [view.groups, view.rare].flatMap((l) => l.groups.flatMap((g) => g.faces));
      expect(shown.filter((f) => f.assetId === secret.id)).toEqual([]);
    }
    await group(a);
    expect(await everyone()).toEqual(before);
  });

  it('a copy of the same file in another’s hands shows none of its names', async () => {
    const { a, others, boris } = home;
    await group(a);
    const b = others.member;
    const copy = await seed(b, { blobId: secret.blobId, visibility: 'private' });
    await inFamily(b, (trx) => spreadFaces(trx, b.ctx.familyId, copy.blobId));
    const faces = async () =>
      ((await b.get(`/assets/${copy.id}/faces`).expect(200)).body as PhotoFaces).faces;
    expect((await faces()).map((f) => [f.state, f.person])).toEqual(Array(5).fill(['open', null]));
    await group(a);
    // Anna is named on a family photo, so she may be suggested; Boris only on A's private one.
    expect((await faces()).map((f) => f.state)).not.toContain('named');
    expect((await faces()).filter((f) => f.state === 'suggested')).toHaveLength(2);
    const view = await seen(b);
    expect(JSON.stringify([await faces(), view.groups, view.rare])).not.toContain('Борис');
    expect(named(view, boris)).toMatchObject({ photoCount: 0, suggestedCount: 0, faceId: null });
    // Nor does A learn that B has it.
    const ofA = [(await seen(a)).groups, (await seen(a)).rare];
    expect(JSON.stringify(ofA)).not.toContain(copy.id);
  });
});

it('another family’s groups, faces and photos are NOT_FOUND', async () => {
  const { a, anna } = await household();
  const stranger = await newFamily().person('owner');
  const { groups } = await seen(a);
  expect(groups.groups.map((g) => g.key)).toContain(`p:${anna}`);
  const [{ id, assetId }] = groups.groups[0].faces as FaceRef[];
  for (const path of [
    ...groups.groups.map((g) => `/faces/groups/${g.key}/faces`),
    `/faces/${id}/picture`,
    `/assets/${assetId}/faces`,
  ]) {
    expect((await stranger.get(path).expect(404)).body).toEqual({ code: 'NOT_FOUND', params: {} });
  }
  expect((await stranger.get(`/faces/groups?person=${anna}`).expect(200)).body).toMatchObject({
    groups: [],
    total: 0,
  });
  const empty = await seen(stranger);
  expect(empty.groups).toMatchObject({ groups: [], total: 0, rare: 0, waiting: 0 });
});
