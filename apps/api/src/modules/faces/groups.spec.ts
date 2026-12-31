import type { INestApplication } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DB, type Database, FamilyDb } from '../../database/index.js';
import { FACE_MODEL } from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person, Seed } from '../assets/people.testing.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import type { FaceGroupPage, FaceRef } from './groups.service.js';
import { FakeEngine, type FaceSeed, faceKit } from './testing.js';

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

/** A photo that was looked at, unless `status` says otherwise. */
async function photo(who: Person, o: Seed = {}, status: string | null = 'ready') {
  const made = await seed(who, o);
  await inFamily(who, (trx) =>
    trx.updateTable('blob').set({ facesStatus: status }).where('id', '=', made.blobId).execute(),
  );
  return made;
}
/** `n` faces, each on a photo of its own; returns the faces' ids. */
async function faces(who: Person, n: number, face: FaceSeed, o: Seed = {}): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(await seedFace(who, (await photo(who, o)).id, face));
  return ids;
}
const list = async (who: Person, query = '') =>
  (await who.get(`/faces/groups${query}`).expect(200)).body as FaceGroupPage;
const keys = (page: FaceGroupPage) => page.groups.map((g) => g.key);
const ofGroup = async (who: Person, key: string, query = '') =>
  (await who.get(`/faces/groups/${key}/faces${query}`).expect(200)).body as {
    faces: FaceRef[];
    nextCursor: string | null;
  };
const invalid = (field: string) => ({ code: 'INVALID_REQUEST', params: { field } });
const NOT_FOUND = { code: 'NOT_FOUND', params: {} };

describe('GET /faces/groups', () => {
  it('lists suggestions first, then nameless groups of three or more, the largest first', async () => {
    const a = await newFamily().person();
    const [anna, boris] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
    const [small, large, rare] = [await seedGroup(a), await seedGroup(a), await seedGroup(a)];
    await faces(a, 3, { group: small });
    await faces(a, 5, { group: large });
    await faces(a, 2, { group: rare });
    await faces(a, 1, { suggested: anna });
    await faces(a, 2, { suggested: boris });
    const page = await list(a);
    expect(page.groups.map((g) => [g.key, g.person, g.count, g.faces.length])).toEqual([
      [`p:${boris}`, { id: boris, name: 'Борис' }, 2, 2],
      [`p:${anna}`, { id: anna, name: 'Анна' }, 1, 1],
      [`g:${large}`, null, 5, 5],
      [`g:${small}`, null, 3, 3],
    ]);
    expect(page).toMatchObject({ total: 4, rare: 1, waiting: 0, nextCursor: null });
  });

  it('orders groups of one size by key', async () => {
    const a = await newFamily().person();
    const groups = [await seedGroup(a), await seedGroup(a), await seedGroup(a)];
    for (const group of groups) await faces(a, 3, { group });
    expect(keys(await list(a))).toEqual(groups.map((id) => `g:${id}`).sort());
  });

  it('shows the six best faces: large and sharp ones first', async () => {
    const a = await newFamily().person();
    const group = await seedGroup(a);
    const box = (side: number) => ({ x: 0.1, y: 0.2, w: side, h: side });
    const ids: string[] = [];
    for (const [side, score] of [
      ...[[0.1, 0.9] as const, [0.4, 0.9] as const, [0.3, 0.9] as const, [0.3, 0.6] as const],
      ...[[0.2, 0.9] as const, [0.15, 0.9] as const, [0.12, 0.9] as const],
    ]) {
      const { id } = await photo(a);
      ids.push(await seedFace(a, id, { group, box: box(side), score }));
    }
    const best = [1, 2, 3, 4, 5, 6].map((i) => ids[i]);
    const [shown] = (await list(a)).groups;
    expect(shown.count).toBe(7);
    expect(shown.faces.map((f) => f.id)).toEqual(best);
    expect(shown.faces[0]).toEqual({
      ...{ id: ids[1], assetId: expect.any(String), pictureVersion: 0 },
      ...{ x: 0.1, y: 0.2, w: 0.4, h: 0.4 },
    });
    // Opened, the group begins with the same ones.
    const all = await ofGroup(a, `g:${group}`);
    expect(all.faces.map((f) => f.id)).toEqual([...best, ids[0]]);
    expect(all.faces.slice(0, 6)).toEqual(shown.faces);
  });

  it('`asOf` is when the last face of the list was put there, to the millisecond', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const group = await seedGroup(a);
    const at = (ms: string) => new Date(`2026-05-01T10:00:00.${ms}Z`);
    await faces(a, 2, { group, placedAt: at('101') });
    await faces(a, 1, { group, placedAt: at('123') });
    // Private to A: nothing B is told may depend on it.
    await faces(a, 1, { group, placedAt: at('457') }, { visibility: 'private' });
    expect((await list(b)).asOf).toBe('2026-05-01T10:00:00.123Z');
    expect((await list(a)).asOf).toBe('2026-05-01T10:00:00.457Z');
    // Every page has the whole list's, not its own.
    await faces(a, 4, { group: await seedGroup(a), placedAt: at('002') });
    expect((await list(b, '?limit=1')).asOf).toBe('2026-05-01T10:00:00.123Z');
  });

  it('with nothing to show `asOf` is long past', async () => {
    const page = await list(await newFamily().person());
    expect(page).toMatchObject({ groups: [], nextCursor: null, total: 0, rare: 0, waiting: 0 });
    expect(new Date(page.asOf).getTime()).toBeLessThan(Date.parse('2000-01-01'));
  });

  it('pages without gaps or repeats', async () => {
    const a = await newFamily().person();
    for (const name of ['Анна', 'Борис', 'Вера']) {
      await faces(a, 2, { suggested: await seedPerson(a, name) });
    }
    for (const n of [3, 4, 3, 3]) await faces(a, n, { group: await seedGroup(a) });
    const whole = await list(a);
    expect(whole.groups).toHaveLength(7);
    for (const limit of [1, 2, 3, 7]) {
      const seen: string[] = [];
      let cursor: string | null = '';
      while (cursor !== null) {
        const page: FaceGroupPage = await list(
          a,
          `?limit=${limit}${cursor && `&cursor=${cursor}`}`,
        );
        expect(page).toMatchObject({ total: 7, rare: 0, asOf: whole.asOf });
        expect(page.groups.length).toBeLessThanOrEqual(limit);
        seen.push(...keys(page));
        cursor = page.nextCursor;
      }
      expect(seen).toEqual(keys(whole));
    }
  });

  it('`rare` lists only nameless groups of one or two', async () => {
    const a = await newFamily().person();
    const [one, two, three] = [await seedGroup(a), await seedGroup(a), await seedGroup(a)];
    await faces(a, 1, { group: one });
    await faces(a, 2, { group: two });
    await faces(a, 3, { group: three });
    await faces(a, 1, { suggested: await seedPerson(a, 'Анна') });
    const page = await list(a, '?rare=true');
    expect(keys(page)).toEqual([`g:${two}`, `g:${one}`]);
    expect(page).toMatchObject({ total: 2, rare: 2 });
    expect(await list(a)).toMatchObject({ total: 2, rare: 2 });
  });

  it('what is rare depends on how many of its faces one sees', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    const group = await seedGroup(a);
    await faces(a, 2, { group });
    await faces(a, 1, { group }, { visibility: 'private' });
    expect(await list(a)).toMatchObject({ groups: [{ count: 3 }], total: 1, rare: 0 });
    expect(await list(b)).toMatchObject({ groups: [], total: 0, rare: 1 });
    expect(await list(b, '?rare=true')).toMatchObject({ groups: [{ count: 2 }], total: 1 });
  });

  it('`person` leaves that person’s suggestion alone', async () => {
    const a = await newFamily().person();
    const [anna, boris] = [await seedPerson(a, 'Анна'), await seedPerson(a, 'Борис')];
    await faces(a, 1, { suggested: anna });
    await faces(a, 2, { suggested: boris });
    await faces(a, 3, { group: await seedGroup(a) });
    await faces(a, 1, { group: await seedGroup(a) });
    const page = await list(a, `?person=${anna}`);
    expect(keys(page)).toEqual([`p:${anna}`]);
    expect(page).toMatchObject({ total: 1, rare: 1, nextCursor: null });
    const vera = await seedPerson(a, 'Вера');
    expect(await list(a, `?person=${vera}`)).toMatchObject({ groups: [], total: 0 });
  });

  it('leaves out faces named, deleted or drawn, and those on documents and in the trash', async () => {
    const a = await newFamily().person();
    const group = await seedGroup(a);
    const anna = await seedPerson(a, 'Анна');
    const [stays] = await faces(a, 1, { group });
    await faces(a, 1, { group, state: 'deleted' });
    await faces(a, 1, { suggested: anna, state: 'deleted' });
    await faces(a, 1, { person: anna });
    await faces(a, 1, { group }, { deleted: true });
    await faces(a, 1, { group }, { kind: 'document' });
    // A drawn frame whose name was taken off: no vector, so nothing to compare it by.
    await faces(a, 1, { drawn: true, state: 'open' });
    expect(await list(a)).toMatchObject({ groups: [], total: 0, rare: 1, waiting: 0 });
    expect((await ofGroup(a, `g:${group}`)).faces.map((f) => f.id)).toEqual([stays]);
    expect((await a.get(`/faces/groups/p:${anna}/faces`).expect(404)).body).toEqual(NOT_FOUND);
  });

  it('`waiting` counts photos not looked at yet, and those whose faces are not grouped yet', async () => {
    const f = newFamily();
    const [a, b] = [await f.person(), await f.person()];
    await photo(a, {}, null);
    await photo(a, {}, 'pending');
    await photo(a, { visibility: 'private' }, null);
    // Found, two on one photo, and not grouped yet.
    const found = await photo(a);
    await seedFace(a, found.id);
    await seedFace(a, found.id);
    // Nothing to wait for on any of these.
    await photo(a);
    await photo(a, {}, 'failed');
    await photo(a, { failed: true }, null);
    await photo(a, { deleted: true }, null);
    await photo(a, { kind: 'video' }, null);
    await photo(a, { kind: 'document' }, null);
    await faces(a, 1, { drawn: true, state: 'open' });
    await faces(a, 1, { state: 'deleted' });
    expect((await list(a)).waiting).toBe(4);
    expect((await list(b)).waiting).toBe(3);
  });

  it('a photo another model failed on is not waiting, whatever faces it had before', async () => {
    const a = await newFamily().person();
    /** One face, waiting to be placed, on a photo that `model` looked at last. */
    const looked = async (model: string, facesStatus: string) => {
      const { id, blobId } = await photo(a);
      await seedFace(a, id);
      await inFamily(a, async (trx) => {
        await trx
          .updateTable('blob')
          .set({ facesStatus, facesModel: model })
          .where('id', '=', blobId)
          .execute();
        await trx
          .updateTable('blobFace')
          .set({ model: 'former' })
          .where('blobId', '=', blobId)
          .execute();
      });
    };
    // Nobody looks at it again, so its old faces are never placed.
    await looked(FACE_MODEL, 'failed');
    expect((await list(a)).waiting).toBe(0);
    // This one is still to be asked for again.
    await looked('former', 'ready');
    expect((await list(a)).waiting).toBe(1);
  });

  it('counts a photo still being processed as waiting', async () => {
    const a = await newFamily().person();
    const { id } = await photo(a, {}, null);
    await inFamily(a, (trx) =>
      trx.updateTable('asset').set({ status: 'processing' }).where('id', '=', id).execute(),
    );
    expect((await list(a)).waiting).toBe(1);
  });

  it('refuses parameters it cannot read', async () => {
    const a = await newFamily().person();
    const cursor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const id = '0193b2f0-0000-7000-8000-000000000000';
    for (const [query, field] of [
      ['rare=yes', 'rare'],
      ['person=anna', 'person'],
      ['limit=0', 'limit'],
      ['limit=101', 'limit'],
      ['limit=ten', 'limit'],
      ['cursor=%00', 'cursor'],
      [`cursor=${cursor([true, 1])}`, 'cursor'],
      [`cursor=${cursor([true, 'x', id])}`, 'cursor'],
      [`cursor=${cursor([true, 1e300, id])}`, 'cursor'],
      [`cursor=${cursor([true, 1, 'x'])}`, 'cursor'],
    ]) {
      expect((await a.get(`/faces/groups?${query}`).expect(400)).body).toEqual(invalid(field));
    }
  });
});

describe('GET /faces/groups/:key/faces', () => {
  it('pages through a group without gaps or repeats', async () => {
    const a = await newFamily().person();
    const anna = await seedPerson(a, 'Анна');
    // Some alike in size: the order must not depend on it alone.
    const ids = [
      ...(await faces(a, 3, { suggested: anna })),
      ...(await faces(a, 2, { suggested: anna, box: { x: 0, y: 0, w: 0.31, h: 0.17 } })),
      ...(await faces(a, 2, { suggested: anna, box: { x: 0, y: 0, w: 0.3, h: 0.7 } })),
    ];
    const key = `p:${anna}`;
    const whole = await ofGroup(a, key);
    expect(whole.nextCursor).toBeNull();
    expect(whole.faces.map((f) => f.id).sort()).toEqual([...ids].sort());
    for (const limit of [1, 2, 3, 7]) {
      const seen: FaceRef[] = [];
      let cursor: string | null = '';
      while (cursor !== null) {
        const page = await ofGroup(a, key, `?limit=${limit}${cursor && `&cursor=${cursor}`}`);
        expect(page.faces.length).toBeLessThanOrEqual(limit);
        seen.push(...page.faces);
        cursor = page.nextCursor;
      }
      expect(seen).toEqual(whole.faces);
    }
  });

  it('a page after the last face is empty, while the group is there', async () => {
    const a = await newFamily().person();
    const group = await seedGroup(a);
    const [first, second] = await faces(a, 2, { group });
    const { nextCursor } = await ofGroup(a, `g:${group}`, '?limit=1');
    await inFamily(a, (trx) =>
      trx.updateTable('face').set({ state: 'deleted' }).where('id', '=', second).execute(),
    );
    expect(await ofGroup(a, `g:${group}`, `?cursor=${nextCursor}`)).toEqual({
      faces: [],
      nextCursor: null,
    });
    await inFamily(a, (trx) =>
      trx.updateTable('face').set({ state: 'deleted' }).where('id', '=', first).execute(),
    );
    expect(
      (await a.get(`/faces/groups/g:${group}/faces?cursor=${nextCursor}`).expect(404)).body,
    ).toEqual(NOT_FOUND);
  });

  it('an unknown or malformed key is NOT_FOUND', async () => {
    const a = await newFamily().person();
    const group = await seedGroup(a);
    await faces(a, 1, { group });
    for (const key of [
      'g:0193b2f0-0000-7000-8000-000000000000',
      'p:0193b2f0-0000-7000-8000-000000000000',
      `p:${group}`,
      group,
      `x:${group}`,
      'g:',
    ]) {
      expect((await a.get(`/faces/groups/${key}/faces`).expect(404)).body, key).toEqual(NOT_FOUND);
    }
  });

  it('refuses parameters it cannot read', async () => {
    const a = await newFamily().person();
    const group = await seedGroup(a);
    await faces(a, 1, { group });
    const cursor = Buffer.from(JSON.stringify(['x', group])).toString('base64url');
    for (const [query, field] of [
      ['limit=0', 'limit'],
      ['limit=201', 'limit'],
      ['cursor=%00', 'cursor'],
      [`cursor=${cursor}`, 'cursor'],
    ]) {
      expect((await a.get(`/faces/groups/g:${group}/faces?${query}`).expect(400)).body).toEqual(
        invalid(field),
      );
    }
  });
});

it('faces tell the version of their photo’s picture (A8c)', async () => {
  const a = await newFamily().person();
  const group = await seedGroup(a);
  await faces(a, 3, { group });
  await inFamily(a, (trx) => trx.updateTable('asset').set({ pictureVersion: 4 }).execute());
  const [first] = (await list(a)).groups;
  expect(first!.faces.map((f) => f.pictureVersion)).toEqual([4, 4, 4]);
  const { faces: all } = await ofGroup(a, `g:${group}`);
  expect(all.map((f) => f.pictureVersion)).toEqual([4, 4, 4]);
  const photo = (await a.get(`/assets/${all[0]!.assetId}/faces`).expect(200)).body;
  expect(photo.faces).toMatchObject([{ pictureVersion: 4 }]);
});
