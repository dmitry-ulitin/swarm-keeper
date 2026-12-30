import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person, Seed } from '../assets/people.testing.js';
import type { Auth } from '../identity/create-auth.js';
import { ownerDatabase } from '../identity/testing.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { NamePlaces } from './name-places.js';
import {
  COMO,
  MOSCOW,
  type Spot,
  VARENNA,
  loadFixturePlaces,
  placeKit,
  unloadPlaces,
} from './testing.js';

const spot = ([latitude, longitude]: Spot) => ({ latitude, longitude });
const LECCO: Spot = [45.8559, 9.397];
const MENTON: Spot = [43.7765, 7.5044];

const owner = ownerDatabase();
let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = placeKit(() => ({ app, db, auth }));
let family: ReturnType<typeof kit.newFamily>;
let who: Person;

beforeAll(async () => {
  ({ app, db, auth } = await kit.startPlacesApp());
  await loadFixturePlaces(owner);
});
afterAll(async () => {
  await app.close();
  await unloadPlaces(owner);
  await owner.destroy();
});
beforeEach(async () => {
  family = kit.newFamily();
  who = await family.person();
});

const taken = async (by: Person, at: Spot | null, o: Seed = {}) => {
  const { id, blobId } = await kit.seed(by, o);
  await kit.place(by, blobId, at);
  if (at) await app.get(NamePlaces).run({ familyId: by.ctx.familyId });
  return id;
};
type Change = { ids: string[]; place: { latitude: number; longitude: number } | null };
const change = (by: Person, changes: Change[], more: object = {}) =>
  by.post('/assets/place', { changes, ...more });
const changed = async (by: Person, changes: Change[], more: object = {}): Promise<Change[]> =>
  (await change(by, changes, more).expect(200)).body.changed;
const placeOf = async (by: Person, id: string) =>
  (await by.get(`/assets/${id}/details`).expect(200)).body.place;
const townOf = async (id: string) => (await placeOf(who, id))?.town?.en ?? null;
const events = (id: string) =>
  kit.inFamily(who, (trx) =>
    trx
      .selectFrom('auditEvent')
      .where('targetId', '=', id)
      .select(['action', 'actorId', 'params'])
      .execute(),
  );

describe('giving a place', () => {
  it('names it at once, and notes only that it changed', async () => {
    const id = await taken(who, null);
    const before = await kit.inFamily(who, (trx) =>
      trx.selectFrom('asset').where('id', '=', id).select('updatedAt').executeTakeFirstOrThrow(),
    );
    expect(await changed(who, [{ ids: [id], place: spot(COMO) }])).toEqual([
      { ids: [id], place: null },
    ]);
    expect(await placeOf(who, id)).toMatchObject({
      ...spot(COMO),
      ...{ byHand: true, town: { ru: 'Комо' }, region: { en: 'Lombardy' } },
    });
    expect(await events(id)).toEqual([
      { action: 'asset.update', actorId: who.ctx.userId, params: { fields: ['place'] } },
    ]);
    const after = await kit.inFamily(who, (trx) =>
      trx.selectFrom('asset').where('id', '=', id).select('updatedAt').executeTakeFirstOrThrow(),
    );
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
  });

  it('corrects the place of the file, and gives it back when taken away', async () => {
    const id = await taken(who, VARENNA);
    await changed(who, [{ ids: [id], place: spot(MOSCOW) }]);
    expect(await townOf(id)).toBe('Moscow');
    expect(await changed(who, [{ ids: [id], place: null }])).toEqual([
      { ids: [id], place: spot(MOSCOW) },
    ]);
    expect(await placeOf(who, id)).toMatchObject({ town: { en: 'Varenna' }, byHand: false });
  });

  it('leaves alone what has a place, by file or by hand, when only the others are meant', async () => {
    const [byFile, byHand, none] = [
      await taken(who, VARENNA),
      await taken(who, null),
      await taken(who, null),
    ];
    await changed(who, [{ ids: [byHand], place: spot(COMO) }]);
    expect(
      await changed(who, [{ ids: [byFile, byHand, none], place: spot(MOSCOW) }], {
        onlyMissing: true,
      }),
    ).toEqual([{ ids: [none], place: null }]);
    expect(await Promise.all([byFile, byHand, none].map(townOf))).toEqual([
      ...['Varenna', 'Como', 'Moscow'],
    ]);
    expect(await events(byFile)).toEqual([]);
  });

  it('answers with what there was, which sent back restores every photo', async () => {
    const ids: string[] = [];
    for (const at of [COMO, MOSCOW, null, COMO]) {
      const id = await taken(who, VARENNA);
      if (at) await changed(who, [{ ids: [id], place: spot(at) }]);
      ids.push(id);
    }
    const before = await changed(who, [{ ids, place: spot(LECCO) }]);
    expect(await Promise.all(ids.map(townOf))).toEqual(['Lecco', 'Lecco', 'Lecco', 'Lecco']);
    expect(before).toHaveLength(3);
    expect(before.find(({ place }) => place?.latitude === COMO[0])!.ids.sort()).toEqual(
      [ids[0], ids[3]].sort(),
    );
    await changed(who, before);
    expect(await Promise.all(ids.map(townOf))).toEqual(['Como', 'Moscow', 'Varenna', 'Como']);
  });

  it('says nothing of a photo that has this very place, or had none to take away', async () => {
    const [same, none] = [await taken(who, null), await taken(who, VARENNA)];
    await changed(who, [{ ids: [same], place: spot(COMO) }]);
    expect(
      await changed(who, [
        { ids: [same], place: spot(COMO) },
        { ids: [none], place: null },
      ]),
    ).toEqual([]);
    expect(await events(same)).toHaveLength(1);
    expect(await events(none)).toEqual([]);
  });

  it('is for videos too, and not for documents', async () => {
    const video = await taken(who, null, { kind: 'video' });
    await changed(who, [{ ids: [video], place: spot(COMO) }]);
    expect(await townOf(video)).toBe('Como');
    const document = (await kit.seed(who, { kind: 'document' })).id;
    await change(who, [{ ids: [document], place: spot(COMO) }]).expect(404);
  });

  it('is for those who may describe the photo; a selection changes whole or not at all', async () => {
    const [other, viewer] = [await family.person(), await family.person('viewer')];
    const shared = await taken(other, null);
    const hidden = await taken(other, null, { visibility: 'private' });
    const mine = await taken(who, null);
    const foreign = await taken(await kit.newFamily().person(), null);
    const deleted = await taken(who, null, { deleted: true });
    await change(viewer, [{ ids: [shared], place: spot(COMO) }]).expect(403);
    for (const gone of [hidden, foreign, deleted, randomUUID()]) {
      const res = await change(who, [{ ids: [mine, gone], place: spot(COMO) }]).expect(404);
      expect(res.body).toEqual({ code: 'NOT_FOUND', params: { id: gone } });
    }
    expect(await townOf(mine)).toBeNull();
    await changed(who, [{ ids: [mine, shared], place: spot(COMO) }]);
    expect(await townOf(shared)).toBe('Como');
  });

  it('refuses what is no place, and ids that make no sense', async () => {
    const id = await taken(who, null);
    const place = spot(COMO);
    for (const bad of [
      { latitude: 0, longitude: 0 },
      { latitude: 91, longitude: 0 },
      { latitude: 1, longitude: 180.1 },
      { latitude: '1', longitude: 1 },
      { latitude: 1 },
      'Como',
      undefined,
    ]) {
      const res = await who.post('/assets/place', { changes: [{ ids: [id], place: bad }] });
      expect([res.status, res.body.params?.field], JSON.stringify(bad)).toEqual([400, 'place']);
    }
    const many = Array.from({ length: 251 }, () => randomUUID());
    for (const [changes, field] of [
      [[], 'changes'],
      [undefined, 'changes'],
      [[{ ids: [], place }], 'ids'],
      [[{ ids: ['x'], place }], 'ids'],
      [
        [
          { ids: [id], place },
          { ids: [id.toUpperCase()], place: null },
        ],
        'ids',
      ],
      [
        [
          { ids: many, place },
          { ids: many.map(() => randomUUID()), place: null },
        ],
        'ids',
      ],
    ] as const) {
      const res = await who.post('/assets/place', { changes });
      expect([res.status, res.body.params?.field]).toEqual([400, field]);
    }
    const res = await who.post('/assets/place', {
      changes: [{ ids: [id], place }],
      onlyMissing: 'yes',
    });
    expect([res.status, res.body.params?.field]).toEqual([400, 'onlyMissing']);
  });
});

describe('what a selection has', () => {
  const at = (time: string, day = '2022-05-25'): Seed => ({ takenAtLocal: `${day}T${time}:00` });
  const summary = async (by: Person, ids: string[]) =>
    (await by.post('/assets/place/summary', { ids }).expect(200)).body;
  const suggested = async (by: Person, ids: string[]): Promise<[string | null, number][]> =>
    (await summary(by, ids)).suggestions.map(
      ({ town, minutes }: { town: { en: string } | null; minutes: number }) => [
        town?.en ?? null,
        minutes,
      ],
    );
  /** A photo with a place and its name, as after the worker. */
  const named = async (by: Person, where: Spot, o: Seed) => {
    const id = await taken(by, where, o);
    await changed(by, [{ ids: [id], place: spot(where) }]);
    return id;
  };

  it('is how many have a place, and how many by hand, of those the caller sees', async () => {
    const ids = [await taken(who, VARENNA), await taken(who, null), await named(who, COMO, {})];
    const hidden = await taken(await family.person(), VARENNA, { visibility: 'private' });
    expect(await summary(who, [...ids, hidden])).toEqual({
      ...{ placed: 2, byHand: 1, suggestions: [] },
    });
  });

  it('is the places of the same day, the nearest in time first, a town once, three at most', async () => {
    const camera = await taken(who, null, at('12:00'));
    await named(who, COMO, at('08:00'));
    await named(who, COMO, at('12:20'));
    await named(who, MOSCOW, at('11:00'));
    await named(who, LECCO, at('16:00'));
    await named(who, MENTON, at('20:00'));
    await named(who, VARENNA, at('12:01', '2022-05-26'));
    expect(await suggested(who, [camera])).toEqual([
      ['Como', 20],
      ['Moscow', 60],
      ['Lecco', 240],
    ]);
    const [first] = (await summary(who, [camera])).suggestions;
    expect(first).toMatchObject({ ...spot(COMO), country: { ru: 'Италия' } });
  });

  it('counts from the nearest of the photos without a place', async () => {
    const [early, late] = [
      await taken(who, null, at('07:00')),
      await taken(who, null, at('09:00', '2022-05-27')),
    ];
    await named(who, COMO, at('10:00', '2022-05-27'));
    await named(who, MOSCOW, at('07:05'));
    expect(await suggested(who, [early, late])).toEqual([
      ['Moscow', 5],
      ['Como', 60],
    ]);
  });

  it('takes the photos of the selection that have a place for the others in it', async () => {
    const camera = await taken(who, null, at('12:00'));
    const phone = await named(who, COMO, at('12:30'));
    expect(await suggested(who, [camera, phone])).toEqual([['Como', 30]]);
    // All have one: then it is about others.
    expect(await suggested(who, [phone])).toEqual([]);
    await named(who, LECCO, at('13:00'));
    expect(await suggested(who, [phone])).toEqual([['Lecco', 30]]);
  });

  it('has a place without a name too, and nothing for photos without a date', async () => {
    const camera = await taken(who, null, at('12:00'));
    await named(who, [30, -40], at('12:10'));
    expect(await suggested(who, [camera])).toEqual([[null, 10]]);
    expect(await suggested(who, [await taken(who, null)])).toEqual([]);
  });

  it('tells nothing of photos the caller does not see', async () => {
    const other = await family.person();
    const camera = await taken(who, null, at('12:00'));
    await named(other, COMO, { ...at('12:01'), visibility: 'private' });
    await taken(other, MOSCOW, { ...at('12:01'), deleted: true });
    await named(await kit.newFamily().person(), LECCO, at('12:01'));
    expect(await suggested(who, [camera])).toEqual([]);
    await named(other, MENTON, at('15:00'));
    expect(await suggested(who, [camera])).toEqual([['Menton', 180]]);
  });

  it('refuses what are no ids', async () => {
    await who.post('/assets/place/summary', { ids: [] }).expect(400);
  });
});
