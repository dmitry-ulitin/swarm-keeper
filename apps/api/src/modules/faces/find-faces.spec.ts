import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { type INestApplication, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
import {
  FACES_RETRY,
  FACE_MODEL,
  FIND_FACES,
  GROUP_FACES,
  requestFaces,
  spreadFaces,
} from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import { ProcessBlob } from '../assets/process-blob.js';
import { fixture } from '../assets/testing.js';
import { purgeAssets } from '../assets/trash/purge.service.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { FaceEngineUnavailable, type FoundFace } from './engine/face-engine.js';
import { type Box, overlap } from './engine/geometry.js';
import { FindFaces } from './find-faces.js';
import { FakeEngine, faceKit } from './testing.js';
import { vectorOf } from './vectors.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = faceKit(() => ({ app, db, auth }));
const { newFamily, seedFace, upload, vector } = kit;

const LAST = { retryCount: 3, retryLimit: 3 };
const LEFT: Box = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
const RIGHT: Box = { x: 0.6, y: 0.5, w: 0.2, h: 0.3 };
const MIDDLE: Box = { x: 0.4, y: 0.1, w: 0.1, h: 0.1 };
const LOW: Box = { x: 0.1, y: 0.7, w: 0.2, h: 0.2 };
/** Moved a little: still the same face. */
const nudged = (box: Box): Box => ({ ...box, x: box.x + 0.01 });
const face = (box: Box, seed = 1): FoundFace => ({ box, score: 0.9, vector: vector(seed) });

const inFamily = <T>(who: Person, fn: Parameters<FamilyDb['run']>[1]) =>
  app.get(FamilyDb).run(who.ctx, fn) as Promise<T>;

const process = (who: Person, blobId: string) =>
  app.get(ProcessBlob).run({ familyId: who.ctx.familyId, blobId });
const find = (who: Person, blobId: string, attempt = LAST) =>
  app.get(FindFaces).run({ familyId: who.ctx.familyId, blobId }, attempt);

const jobs = async (name: string, field: 'blobId' | 'familyId', id: string) =>
  (
    await sql<{ data: unknown }>`select data from pgboss.job
      where name = ${name} and data->>${sql.lit(field)} = ${id}`.execute(db)
  ).rows.map((r) => r.data);
const asked = (blobId: string) => jobs(FIND_FACES, 'blobId', blobId);
const grouping = (who: Person) => jobs(GROUP_FACES, 'familyId', who.ctx.familyId);

const blobOf = (who: Person, blobId: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('blob')
        .select(['facesStatus', 'facesError', 'facesModel', 'facesRequestedAt'])
        .where('id', '=', blobId)
        .executeTakeFirstOrThrow(),
    );
const found = (who: Person, blobId: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx.selectFrom('blobFace').selectAll().where('blobId', '=', blobId).orderBy('x').execute(),
    );
const facesOf = (who: Person, assetId: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx.selectFrom('face').selectAll().where('assetId', '=', assetId).orderBy('x').execute(),
    );
const orphans = async (who: Person) =>
  (
    await app
      .get(FamilyDb)
      .run(who.ctx, (trx) => trx.selectFrom('orphanObject').select('storageKey').execute())
  ).map((r) => r.storageKey);
const assetOf = (who: Person, id: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('asset')
        .select(['status', 'updatedAt'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    );
const previewOf = async (who: Person, blobId: string) =>
  (
    await app
      .get(FamilyDb)
      .run(who.ctx, (trx) =>
        trx
          .selectFrom('blobDerivative')
          .select('storageKey')
          .where('blobId', '=', blobId)
          .where('kind', '=', 'preview_1440')
          .executeTakeFirstOrThrow(),
      )
  ).storageKey;
const purge = (who: Person, id: string) =>
  inFamily<void>(who, async (trx) => {
    await trx.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', id).execute();
    await purgeAssets(trx, who.ctx.familyId, null, [id], app.get(JobsService));
  });
const change = (who: Person, id: string, values: Record<string, unknown>) =>
  inFamily(who, (trx) => trx.updateTable('face').set(values).where('id', '=', id).execute());
const newPerson = async (who: Person, name: string) =>
  (
    await app
      .get(FamilyDb)
      .run(who.ctx, (trx) =>
        trx
          .insertInto('person')
          .values({ familyId: who.ctx.familyId, name })
          .returning('id')
          .executeTakeFirstOrThrow(),
      )
  ).id;

/** A photo of `who`, processed; its faces are asked for. */
async function photo(who: Person, file: string | Uint8Array = 'exif-orient6.jpg') {
  const asset = await upload(who, file);
  await process(who, asset.blobId);
  return asset;
}

describe('finding faces', () => {
  const engine = new FakeEngine();
  let storage: BlobStorage;

  beforeAll(async () => {
    ({ app, db, auth } = await kit.startFacesApp({ engine }));
    storage = app.get(BLOB_STORAGE);
  });
  afterAll(() => app.close());
  beforeEach(() => {
    engine.model = FACE_MODEL;
    engine.faces = [face(LEFT, 1), face(RIGHT, 2)];
    engine.meanwhile = undefined;
  });

  const pictures = (keys: string[]) => Promise.all(keys.map((key) => storage.head(key)));

  describe('asking', () => {
    it('asks once about a processed photo', async () => {
      const family = newFamily();
      const a = await family.person();
      const p = await photo(a);
      expect(await blobOf(a, p.blobId)).toMatchObject({
        facesStatus: 'pending',
        facesRequestedAt: expect.any(Date),
      });
      expect(await asked(p.blobId)).toEqual([{ familyId: a.ctx.familyId, blobId: p.blobId }]);
      // The same bytes from someone else wait for the same job.
      await upload(await family.person(), 'exif-orient6.jpg');
      expect(await asked(p.blobId)).toHaveLength(1);
    });

    it('does not ask about a document, a PDF or a video', async () => {
      const a = await newFamily().person();
      for (const other of [
        await upload(a, 'exif-orient6.jpg', 'image/jpeg', 'document'),
        await upload(a, 'text.pdf', 'application/pdf'),
        await upload(a, 'clip.mp4', 'video/mp4'),
      ]) {
        await process(a, other.blobId);
        expect((await blobOf(a, other.blobId)).facesStatus).toBeNull();
        expect(await asked(other.blobId)).toEqual([]);
      }
    });

    it('asks about a photo moved from documents', async () => {
      const a = await newFamily().person();
      const doc = await upload(a, 'exif-orient6.jpg', 'image/jpeg', 'document');
      await process(a, doc.blobId);
      await a.post('/assets/kind', { ids: [doc.id], kind: 'photo' }).expect(200);
      expect((await blobOf(a, doc.blobId)).facesStatus).toBe('pending');
      expect(await asked(doc.blobId)).toHaveLength(1);
    });

    it('keeps the faces of a photo made a document, and adds none when it comes back', async () => {
      const a = await newFamily().person();
      const p = await photo(a);
      await find(a, p.blobId);
      const before = await facesOf(a, p.id);
      expect(before).toHaveLength(2);
      await a.post('/assets/kind', { ids: [p.id], kind: 'document' }).expect(200);
      expect(await facesOf(a, p.id)).toEqual(before);
      await a.post('/assets/kind', { ids: [p.id], kind: 'photo' }).expect(200);
      expect(await facesOf(a, p.id)).toEqual(before);
      expect(await asked(p.blobId)).toHaveLength(1);
    });
  });

  it('writes down what it found, for the blob and for the photo', async () => {
    const a = await newFamily().person();
    const p = await photo(a);
    const before = await assetOf(a, p.id);
    await find(a, p.blobId);
    expect(await blobOf(a, p.blobId)).toMatchObject({
      facesStatus: 'ready',
      facesError: null,
      facesModel: FACE_MODEL,
    });
    const blobFaces = await found(a, p.blobId);
    expect(blobFaces.map((f) => [f.model, vectorOf(f.vector)])).toEqual([
      [FACE_MODEL, vector(1)],
      [FACE_MODEL, vector(2)],
    ]);
    const faces = await facesOf(a, p.id);
    expect(faces.map((f) => f.blobFaceId)).toEqual(blobFaces.map((f) => f.id));
    for (const f of faces) {
      expect(f).toMatchObject({ source: 'found', state: 'open', placedAt: null, personId: null });
    }
    expect(faces[0].x).toBeCloseTo(LEFT.x);
    expect(faces[1].h).toBeCloseTo(RIGHT.h);
    expect((await assetOf(a, p.id)).updatedAt.getTime()).toBeGreaterThan(
      before.updatedAt.getTime(),
    );
    expect(await grouping(a)).toEqual([{ familyId: a.ctx.familyId }]);
  });

  it('its faces are grouped a little later, with those of the next photos; an answer at once', async () => {
    const a = await newFamily().person();
    const p = await photo(a);
    await find(a, p.blobId);
    const delays = async () =>
      (
        await sql<{
          delay: number;
        }>`select extract(epoch from start_after - created_on)::int as delay
          from pgboss.job where name = ${GROUP_FACES} and data->>'familyId' = ${a.ctx.familyId}
          order by start_after - created_on`.execute(db)
      ).rows.map((r) => r.delay);
    const [later, ...more] = await delays();
    expect(more).toEqual([]);
    expect(later).toBeGreaterThanOrEqual(3);
    // A single upload's suggestion comes within 10 s, the rest of the way included.
    expect(later).toBeLessThanOrEqual(6);
    const [one] = await facesOf(a, p.id);
    await a.post('/faces/name', { faceIds: [one.id], name: 'Anna' }).expect(200);
    expect((await delays())[0]).toBe(0);
  });

  it('a photo without faces is ready, with nothing to group', async () => {
    const a = await newFamily().person();
    const p = await photo(a);
    engine.faces = [];
    await find(a, p.blobId);
    expect((await blobOf(a, p.blobId)).facesStatus).toBe('ready');
    expect(await facesOf(a, p.id)).toEqual([]);
    expect(await grouping(a)).toEqual([]);
  });

  it('gives the same file in two hands faces of their own', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const mine = await upload(a, 'exif-orient6.jpg');
    const theirs = await upload(b, 'exif-orient6.jpg');
    expect(theirs.blobId).toBe(mine.blobId);
    await process(a, mine.blobId);
    await find(a, mine.blobId);
    expect(await facesOf(a, mine.id)).toHaveLength(2);
    expect(await facesOf(b, theirs.id)).toHaveLength(2);

    // A third copy comes when the bytes were looked at already.
    const c = await family.person();
    const before = await assetOf(a, mine.id);
    const late = await upload(c, 'exif-orient6.jpg');
    const faces = await facesOf(c, late.id);
    expect(faces.map((f) => [f.state, f.placedAt])).toEqual([
      ['open', null],
      ['open', null],
    ]);
    expect(await asked(mine.blobId)).toHaveLength(1);
    expect(await grouping(a)).toHaveLength(2);
    // Nobody else's photo tells that it came.
    expect(await assetOf(a, mine.id)).toEqual(before);
  });

  it('makes no second face where one was drawn, neither found nor spread', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const p = await photo(a);
    const drawn = await seedFace(a, p.id, {
      box: nudged(LEFT),
      drawn: true,
      person: await newPerson(a, 'Anna'),
    });
    await find(a, p.blobId);
    const faces = await facesOf(a, p.id);
    expect(faces.map((f) => f.source)).toEqual(['drawn', 'found']);
    expect(faces[0]).toMatchObject({ id: drawn, state: 'named', blobFaceId: null });
    await inFamily(a, (trx) => spreadFaces(trx, a.ctx.familyId, p.blobId));
    expect(await facesOf(a, p.id)).toEqual(faces);
    // Another's copy knows nothing of it.
    const theirs = await upload(b, 'exif-orient6.jpg');
    expect((await facesOf(b, theirs.id)).map((f) => f.source)).toEqual(['found', 'found']);
  });

  describe('running again', () => {
    it('changes nothing with the same model', async () => {
      const a = await newFamily().person();
      const p = await photo(a);
      await find(a, p.blobId);
      const before = [await found(a, p.blobId), await facesOf(a, p.id), await blobOf(a, p.blobId)];
      await inFamily(a, (trx) =>
        requestFaces(trx, app.get(JobsService), a.ctx.familyId, [p.blobId]),
      );
      engine.faces = [];
      await find(a, p.blobId);
      expect([await found(a, p.blobId), await facesOf(a, p.id), await blobOf(a, p.blobId)]).toEqual(
        before,
      );
      expect(await asked(p.blobId)).toHaveLength(1);
      expect(await orphans(a)).toEqual([]);
    });

    it('two runs at once write one set of rows and pictures', async () => {
      const a = await newFamily().person();
      const p = await photo(a);
      let arrived = 0;
      let release!: () => void;
      const both = new Promise<void>((resolve) => (release = resolve));
      engine.meanwhile = () => {
        arrived += 1;
        if (arrived === 2) release();
        return both;
      };
      await Promise.all([find(a, p.blobId), find(a, p.blobId)]);
      const rows = await found(a, p.blobId);
      expect(rows).toHaveLength(2);
      expect(await facesOf(a, p.id)).toHaveLength(2);
      // The second one found it settled.
      expect(await grouping(a)).toHaveLength(1);
      const parked = await orphans(a);
      for (const { pictureKey } of rows) expect(parked).not.toContain(pictureKey);
      expect(await pictures(rows.map((r) => r.pictureKey))).not.toContain(null);
    });

    it('a run stopped midway leaves nothing behind once it is repeated', async () => {
      const a = await newFamily().person();
      const p = await photo(a);
      const written = new Set<string>();
      const put = storage.put.bind(storage);
      let puts = 0;
      storage.put = async (key, bytes, mime) => {
        puts += 1;
        if (puts === 2) throw new Error('stopped');
        written.add(key);
        await put(key, bytes, mime);
      };
      try {
        await expect(find(a, p.blobId, { retryCount: 0, retryLimit: 3 })).rejects.toThrow(
          'stopped',
        );
        expect((await blobOf(a, p.blobId)).facesStatus).toBe('pending');
        expect(await found(a, p.blobId)).toEqual([]);
        await find(a, p.blobId, { retryCount: 1, retryLimit: 3 });
      } finally {
        storage.put = put;
      }
      const used = (await found(a, p.blobId)).map((f) => f.pictureKey);
      expect(used).toHaveLength(2);
      expect([...written].sort()).toEqual([...used].sort());
      expect(await facesOf(a, p.id)).toHaveLength(2);
    });
  });

  describe('with another model', () => {
    it('keeps what people decided, by the place on the photo', async () => {
      const a = await newFamily().person();
      const anna = await newPerson(a, 'Anna');
      const boris = await newPerson(a, 'Boris');
      const p = await photo(a);
      engine.model = 'former';
      engine.faces = [face(LEFT, 1), face(MIDDLE, 2), face(RIGHT, 3), face(LOW, 4)];
      await find(a, p.blobId);
      const old = await found(a, p.blobId);
      expect(old.every((f) => f.model === 'former')).toBe(true);
      const byPlace = async () => {
        const faces = await facesOf(a, p.id);
        return (box: Box) => faces.find((f) => overlap(f, box) > 0.5);
      };
      const first = await byPlace();
      const [left, middle, right, low] = [LEFT, MIDDLE, RIGHT, LOW].map((box) => first(box)!.id);
      await change(a, left, { state: 'named', personId: anna, placedAt: new Date() });
      await change(a, middle, { state: 'deleted', placedAt: new Date() });
      await change(a, right, { suggestedId: anna, similarity: 0.5, placedAt: new Date() });
      await inFamily(a, (trx) =>
        trx
          .insertInto('faceRefusal')
          .values({ familyId: a.ctx.familyId, faceId: right, personId: boris })
          .execute(),
      );
      const drawnAt: Box = { x: 0.8, y: 0.05, w: 0.1, h: 0.1 };
      const drawn = await seedFace(a, p.id, { box: drawnAt, drawn: true, person: boris });
      const drawnBefore = (await facesOf(a, p.id)).find((f) => f.id === drawn);

      await inFamily(a, (trx) =>
        requestFaces(trx, app.get(JobsService), a.ctx.familyId, [p.blobId]),
      );
      expect((await blobOf(a, p.blobId)).facesStatus).toBe('pending');
      expect(await asked(p.blobId)).toHaveLength(2);
      engine.model = FACE_MODEL;
      const NEW: Box = { x: 0.45, y: 0.75, w: 0.1, h: 0.1 };
      engine.faces = [
        face(nudged(LEFT), 11),
        face(nudged(MIDDLE), 12),
        face(nudged(RIGHT), 13),
        face(NEW, 15),
      ];
      await find(a, p.blobId);

      expect(await blobOf(a, p.blobId)).toMatchObject({
        facesStatus: 'ready',
        facesModel: FACE_MODEL,
      });
      const fresh = await found(a, p.blobId);
      expect(fresh).toHaveLength(4);
      expect(fresh.every((f) => f.model === FACE_MODEL)).toBe(true);
      const vectorFor = (id: string | null | undefined) => {
        const row = fresh.find((f) => f.id === id);
        return row && vectorOf(row.vector);
      };
      const now = await byPlace();
      expect(now(LEFT)).toMatchObject({ id: left, state: 'named', personId: anna });
      expect(vectorFor(now(LEFT)!.blobFaceId)).toEqual(vector(11));
      expect(now(MIDDLE)).toMatchObject({ id: middle, state: 'deleted' });
      // An open one keeps its refusals but is compared anew.
      expect(now(RIGHT)).toMatchObject({
        id: right,
        state: 'open',
        suggestedId: null,
        similarity: null,
        placedAt: null,
      });
      expect(vectorFor(now(RIGHT)!.blobFaceId)).toEqual(vector(13));
      expect(
        await inFamily<unknown[]>(a, (trx) =>
          trx.selectFrom('faceRefusal').selectAll().where('faceId', '=', right).execute(),
        ),
      ).toHaveLength(1);
      expect(now(LOW)).toBeUndefined();
      expect(now(NEW)).toMatchObject({ state: 'open', placedAt: null });
      expect((await facesOf(a, p.id)).some((f) => f.id === low)).toBe(false);
      expect((await facesOf(a, p.id)).find((f) => f.id === drawn)).toEqual(drawnBefore);
      expect((await orphans(a)).sort()).toEqual(old.map((f) => f.pictureKey).sort());
      expect(await pictures(fresh.map((f) => f.pictureKey))).not.toContain(null);
      // Anna's averages were made of the former vectors.
      const people = await inFamily<{ id: string; facesStale: boolean }[]>(a, (trx) =>
        trx.selectFrom('person').select(['id', 'facesStale']).execute(),
      );
      expect(people.find((x) => x.id === anna)?.facesStale).toBe(true);
      expect(people.find((x) => x.id === boris)?.facesStale).toBe(false);
    });

    it('a named face no longer found stays, without a vector', async () => {
      const a = await newFamily().person();
      const anna = await newPerson(a, 'Anna');
      const p = await photo(a);
      engine.model = 'former';
      await find(a, p.blobId);
      const [left] = await facesOf(a, p.id);
      await change(a, left.id, { state: 'named', personId: anna });
      await inFamily(a, (trx) =>
        requestFaces(trx, app.get(JobsService), a.ctx.familyId, [p.blobId]),
      );
      engine.model = FACE_MODEL;
      engine.faces = [];
      const jobsBefore = (await grouping(a)).length;
      await find(a, p.blobId);
      expect(await facesOf(a, p.id)).toEqual([
        expect.objectContaining({
          id: left.id,
          state: 'named',
          personId: anna,
          blobFaceId: null,
          x: left.x,
        }),
      ]);
      expect(await grouping(a)).toHaveLength(jobsBefore + 1);
    });

    it('a document meanwhile gets the new vectors when it comes back to photos', async () => {
      const a = await newFamily().person();
      const anna = await newPerson(a, 'Anna');
      const p = await photo(a);
      engine.model = 'former';
      await find(a, p.blobId);
      const [left, right] = await facesOf(a, p.id);
      await change(a, left.id, { state: 'named', personId: anna });
      await inFamily(a, (trx) =>
        requestFaces(trx, app.get(JobsService), a.ctx.familyId, [p.blobId]),
      );
      await a.post('/assets/kind', { ids: [p.id], kind: 'document' }).expect(200);
      engine.model = FACE_MODEL;
      engine.faces = [face(nudged(LEFT), 11)];
      await find(a, p.blobId);
      expect(await facesOf(a, p.id)).toHaveLength(2);
      await a.post('/assets/kind', { ids: [p.id], kind: 'photo' }).expect(200);
      const [fresh] = await found(a, p.blobId);
      const faces = await facesOf(a, p.id);
      expect(faces.map((f) => f.id)).not.toContain(right.id);
      expect(faces).toEqual([
        expect.objectContaining({ id: left.id, personId: anna, blobFaceId: fresh.id }),
      ]);
    });
  });

  it('fails on the last attempt when the preview cannot be read; the photo stays ready', async () => {
    const a = await newFamily().person();
    const p = await photo(a);
    await storage.put(await previewOf(a, p.blobId), Buffer.from('not a picture'), 'image/webp');
    await expect(find(a, p.blobId, { retryCount: 2, retryLimit: 3 })).rejects.toThrow();
    expect((await blobOf(a, p.blobId)).facesStatus).toBe('pending');
    await find(a, p.blobId, LAST);
    expect(await blobOf(a, p.blobId)).toMatchObject({
      facesStatus: 'failed',
      facesError: 'FACES_FAILED',
      facesModel: FACE_MODEL,
    });
    expect((await assetOf(a, p.id)).status).toBe('ready');
    // The same model would fail again: it is not asked twice.
    await inFamily(a, (trx) => requestFaces(trx, app.get(JobsService), a.ctx.familyId, [p.blobId]));
    expect(await asked(p.blobId)).toHaveLength(1);
  });

  it('fails on the last attempt when there is no preview: none will ever come', async () => {
    const [a, b] = [await newFamily().person(), await newFamily().person()];
    const [gone, never] = [await photo(a), await photo(b)];
    await storage.delete(await previewOf(a, gone.blobId));
    await inFamily(b, (trx) =>
      trx.deleteFrom('blobDerivative').where('blobId', '=', never.blobId).execute(),
    );
    for (const [who, { blobId }] of [[a, gone] as const, [b, never] as const]) {
      const before = Date.now();
      await find(who, blobId, LAST);
      const blob = await blobOf(who, blobId);
      expect(blob).toMatchObject({ facesStatus: 'failed', facesError: 'FACES_FAILED' });
      // The last try: the safety net looks again 30 days from here.
      expect(blob.facesRequestedAt!.getTime()).toBeGreaterThanOrEqual(before);
    }
  });

  describe('what is not the photo’s fault leaves it waiting, after the last attempt too', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
      engine.broken = undefined;
    });

    /** Goes wrong, is still asked for, and is found once all is well again. */
    async function waits(why: string, wrong: () => void) {
      const a = await newFamily().person();
      const p = await photo(a);
      const before = await blobOf(a, p.blobId);
      wrong();
      await expect(find(a, p.blobId, LAST)).rejects.toThrow(why);
      expect(await blobOf(a, p.blobId)).toEqual(before);
      expect(before.facesStatus).toBe('pending');
      vi.restoreAllMocks();
      engine.broken = undefined;
      // Pictures stored already are written over: none of them is deleted later.
      expect(await orphans(a)).toEqual([]);
      await find(a, p.blobId, LAST);
      expect(await facesOf(a, p.id)).toHaveLength(2);
      expect(await pictures((await found(a, p.blobId)).map((f) => f.pictureKey))).not.toContain(
        null,
      );
    }

    it('a storage that does not answer', () =>
      waits('ECONNREFUSED', () => {
        vi.spyOn(storage, 'read').mockRejectedValue(new Error('connect ECONNREFUSED'));
      }));

    it('a bucket that is not there', () =>
      waits('no bucket', () => {
        vi.spyOn(storage, 'read').mockRejectedValue(
          Object.assign(new Error('no bucket'), {
            name: 'NoSuchBucket',
            $metadata: { httpStatusCode: 404 },
          }),
        );
      }));

    it('a storage that breaks off in the middle of the preview', () =>
      waits('socket hang up', () => {
        vi.spyOn(storage, 'read').mockResolvedValue(
          Readable.from(
            (async function* () {
              yield Buffer.from('RIFF');
              throw new Error('socket hang up');
            })(),
          ),
        );
      }));

    it('a storage that never answers: the attempt ends by itself', async () => {
      const a = await newFamily().person();
      const p = await photo(a);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const asked = new Promise<void>((resolve) => {
        vi.spyOn(storage, 'read').mockImplementation(() => {
          resolve();
          return new Promise(() => undefined);
        });
      });
      const run = expect(find(a, p.blobId, LAST)).rejects.toThrow('did not answer');
      await asked;
      // Long before the job itself expires, which would count against the photo.
      await vi.advanceTimersByTimeAsync((FACES_RETRY.expireInSeconds * 1000) / 5);
      await run;
      expect((await blobOf(a, p.blobId)).facesStatus).toBe('pending');
    });

    it('a storage that is full, with a picture stored already', () =>
      waits('storage is full', () => {
        const put = storage.put.bind(storage);
        vi.spyOn(storage, 'put')
          .mockImplementationOnce(put)
          .mockRejectedValue(new Error('storage is full'));
      }));

    it('models that do not load, without a word per photo', async () => {
      const said = (['warn', 'error'] as const).map((level) =>
        vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
      );
      await waits('protobuf', () => {
        engine.broken = new FaceEngineUnavailable('protobuf parsing failed');
        said.forEach((spy) => spy.mockClear());
      });
      for (const spy of said) expect(spy).not.toHaveBeenCalled();
    });

    it('a full storage, and the photo purged meanwhile: what was stored is parked', async () => {
      const a = await newFamily().person();
      const p = await photo(a);
      const put = storage.put.bind(storage);
      const written: string[] = [];
      vi.spyOn(storage, 'put').mockImplementation(async (key, bytes, mime) => {
        if (written.length === 1) {
          await purge(a, p.id);
          throw new Error('storage is full');
        }
        written.push(key);
        await put(key, bytes, mime);
      });
      await expect(find(a, p.blobId, LAST)).rejects.toThrow('storage is full');
      expect(await orphans(a)).toEqual(expect.arrayContaining(written));
    });
  });

  it('purged while it was looked at: no rows, and the pictures are parked', async () => {
    const a = await newFamily().person();
    const p = await photo(a);
    engine.meanwhile = () => purge(a, p.id);
    const parkedBefore = await orphans(a);
    await find(a, p.blobId);
    expect(parkedBefore).toEqual([]);
    expect(await found(a, p.blobId)).toEqual([]);
    const pictureKeys = (await orphans(a)).filter((key) => key.includes('/faces/'));
    expect(pictureKeys).toHaveLength(2);
    expect(await pictures(pictureKeys)).not.toContain(null);
    // The job of a photo already gone does nothing.
    await expect(find(a, p.blobId)).resolves.toBeUndefined();
  });
});

describe('the real models on a real upload', () => {
  beforeAll(async () => {
    ({ app, db, auth } = await kit.startFacesApp());
  });
  afterAll(() => app.close());

  it('finds a crew of six, each with a picture', { timeout: 120_000 }, async () => {
    const a = await newFamily().person();
    const p = await photo(a, 'faces/crew-1994.jpg');
    await find(a, p.blobId);
    expect(await blobOf(a, p.blobId)).toMatchObject({
      facesStatus: 'ready',
      facesModel: 'buffalo_l',
    });
    const rows = await found(a, p.blobId);
    expect(rows).toHaveLength(6);
    const faces = await facesOf(a, p.id);
    expect(faces.map((f) => [f.state, f.placedAt])).toEqual(Array(6).fill(['open', null]));
    for (const { pictureKey } of rows) {
      const picture = await sharp(
        await buffer(await app.get<BlobStorage>(BLOB_STORAGE).read(pictureKey)),
      ).metadata();
      expect(picture).toMatchObject({ format: 'webp', width: 256, height: 256 });
    }
    expect(await grouping(a)).toHaveLength(1);
  });

  it(
    'places a face on the upright picture, however it is stored',
    { timeout: 120_000 },
    async () => {
      const a = await newFamily().person();
      const upright = await readFile(fixture('faces/collins-1998.jpg'));
      // Orientation 6 is shown turned by 90° clockwise, so it is stored turned the other way.
      const sideways = await sharp(upright)
        .rotate(270)
        .withMetadata({ orientation: 6 })
        .jpeg({ quality: 95 })
        .toBuffer();
      const places = [];
      for (const bytes of [upright, sideways]) {
        const p = await photo(a, bytes);
        await find(a, p.blobId);
        const faces = await facesOf(a, p.id);
        expect(faces).toHaveLength(1);
        places.push(faces[0]);
      }
      for (const side of ['x', 'y', 'w', 'h'] as const) {
        expect(Math.abs(places[0][side] - places[1][side]), side).toBeLessThan(0.02);
      }
    },
  );
});
