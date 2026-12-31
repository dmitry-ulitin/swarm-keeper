import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
import { type Box, CROP_FACE, FIND_FACES, GROUP_FACES } from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import { type Turn, editsOf, turnBox } from '../assets/picture-edits.js';
import { ProcessBlob } from '../assets/process-blob.js';
import { RenderEdits } from '../assets/render-edits.js';
import { RENDER_EDITS, type RenderEditsJob } from '../assets/jobs.js';
import { requestCopy, showPicture } from '../assets/show-picture.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { CropFace } from './crop-face.js';
import type { FoundFace } from './engine/face-engine.js';
import { FindFaces } from './find-faces.js';
import { FakeEngine, faceKit } from './testing.js';

const LEFT: Box = { x: 0.1, y: 0.15, w: 0.2, h: 0.25 };
const RIGHT: Box = { x: 0.6, y: 0.5, w: 0.2, h: 0.3 };
const MIDDLE: Box = { x: 0.4, y: 0.05, w: 0.1, h: 0.1 };
const LOW: Box = { x: 0.1, y: 0.7, w: 0.2, h: 0.2 };

/** Faces stay who they are when their picture is turned (A8c). */
describe('the faces of a turned photo', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  const engine = new FakeEngine();
  const kit = faceKit(() => ({ app, db, auth }));
  const { newFamily, inFamily, seedFace, seedGroup, seedPerson, upload, vector, jobsOf } = kit;

  beforeAll(async () => {
    ({ app, db, auth } = await kit.startFacesApp({ engine }));
  });
  beforeEach(() => {
    engine.faces = [];
  });
  afterAll(() => app.close());

  const found = (box: Box, seed: number): FoundFace => ({ box, score: 0.9, vector: vector(seed) });

  async function photo(who: Person) {
    const p = await upload(who, 'exif-orient6.jpg');
    await app.get(ProcessBlob).run({ familyId: who.ctx.familyId, blobId: p.blobId });
    return p;
  }

  /** Turns the photo as the route and the job do; returns the blob it shows then. */
  async function turn(who: Person, assetId: string, to: Turn): Promise<string> {
    const { familyId } = who.ctx;
    const edits = editsOf(to);
    if (edits === null) {
      await inFamily(who, (trx) => showPicture(trx, app.get(JobsService), familyId, assetId, null));
    } else {
      await inFamily(who, (trx) =>
        requestCopy(trx, app.get(JobsService), familyId, assetId, edits),
      );
      const jobs = (await jobsOf(who, RENDER_EDITS)) as unknown as RenderEditsJob[];
      for (const job of jobs) await app.get(RenderEdits).run(job);
    }
    const { blobId } = await inFamily(who, (trx) =>
      trx.selectFrom('asset').select('blobId').where('id', '=', assetId).executeTakeFirstOrThrow(),
    );
    return blobId;
  }

  const look = (who: Person, blobId: string) =>
    app.get(FindFaces).run({ familyId: who.ctx.familyId, blobId });
  const faces = (who: Person, assetId: string) =>
    inFamily(who, (trx) =>
      trx.selectFrom('face').selectAll().where('assetId', '=', assetId).orderBy('id').execute(),
    );
  const face = async (who: Person, assetId: string, id: string) =>
    (await faces(who, assetId)).find((f) => f.id === id)!;
  const expectAt = (at: Box, box: Box) => {
    for (const side of ['x', 'y', 'w', 'h'] as const) expect(at[side]).toBeCloseTo(box[side], 5);
  };
  /** Objects that the next sweep erases. */
  const parked = async (who: Person) =>
    (
      await inFamily(who, (trx) => trx.selectFrom('orphanObject').select('storageKey').execute())
    ).map((o) => o.storageKey);
  const blobOfFace = (who: Person, blobFaceId: string | null) =>
    inFamily(who, (trx) =>
      trx.selectFrom('blobFace').select('blobId').where('id', '=', blobFaceId!).executeTakeFirst(),
    );

  it.each([90, 180, 270] as const)('keep their names, turned by %i', async (to) => {
    const who = await newFamily().person();
    const p = await photo(who);
    const anna = await seedPerson(who, 'Anna');
    const id = await seedFace(who, p.id, { box: LEFT, person: anna });
    const shown = await turn(who, p.id, to);
    const turned = await face(who, p.id, id);
    expect(turned).toMatchObject({ state: 'named', personId: anna });
    expectAt(turned, turnBox(LEFT, to));
    expect(await jobsOf(who, FIND_FACES)).toContainEqual({
      familyId: who.ctx.familyId,
      blobId: shown,
    });

    engine.faces = [found(turnBox(LEFT, to), 1), found(turnBox(RIGHT, to), 2)];
    await look(who, shown);
    const after = await face(who, p.id, id);
    expect(after).toMatchObject({ state: 'named', personId: anna });
    expect(await blobOfFace(who, after.blobFaceId)).toEqual({ blobId: shown });
    // One the engine finds only now is there too.
    expect(await faces(who, p.id)).toHaveLength(2);
  });

  it('are as they were when the photo is turned back', async () => {
    const who = await newFamily().person();
    const p = await photo(who);
    const anna = await seedPerson(who, 'Anna');
    const id = await seedFace(who, p.id, { box: LEFT, person: anna });
    const before = await face(who, p.id, id);
    await turn(who, p.id, 90);
    await turn(who, p.id, 270);
    expectAt(await face(who, p.id, id), turnBox(LEFT, 270));
    expect(await turn(who, p.id, 0)).toBe(p.blobId);
    const after = await face(who, p.id, id);
    // What was found on the uploaded file is still known: nobody looks at it again.
    expect(after).toMatchObject({ blobFaceId: before.blobFaceId, personId: anna });
    expectAt(after, LEFT);
    expect(await faces(who, p.id)).toHaveLength(1);
  });

  it('stay refused and deleted; open ones are grouped anew', async () => {
    const who = await newFamily().person();
    const p = await photo(who);
    const anna = await seedPerson(who, 'Anna');
    const group = await seedGroup(who);
    const open = await seedFace(who, p.id, { box: LEFT, group });
    const deleted = await seedFace(who, p.id, { box: RIGHT, state: 'deleted' });
    await inFamily(who, (trx) =>
      trx
        .insertInto('faceRefusal')
        .values({ familyId: who.ctx.familyId, faceId: open, personId: anna })
        .execute(),
    );
    const grouping = (await jobsOf(who, GROUP_FACES)).length;
    const shown = await turn(who, p.id, 90);
    engine.faces = [found(turnBox(LEFT, 90), 1), found(turnBox(RIGHT, 90), 2)];
    await look(who, shown);
    expect(await face(who, p.id, open)).toMatchObject({
      state: 'open',
      groupId: null,
      placedAt: null,
    });
    expect(await kit.refusedFor(who, open)).toEqual([anna]);
    const gone = await face(who, p.id, deleted);
    expect(gone.state).toBe('deleted');
    expect(await blobOfFace(who, gone.blobFaceId)).toEqual({ blobId: shown });
    expect(await faces(who, p.id)).toHaveLength(2);
    expect((await jobsOf(who, GROUP_FACES)).length).toBeGreaterThan(grouping);
    const { stale } = await inFamily(who, (trx) =>
      trx.selectFrom('faceGroup').select('stale').where('id', '=', group).executeTakeFirstOrThrow(),
    );
    expect(stale).toBe(true);
  });

  it('drawn by hand get a picture of their new place, under a key of its own', async () => {
    const who = await newFamily().person();
    const p = await photo(who);
    const id = await seedFace(who, p.id, { box: LEFT, drawn: true });
    const job = { familyId: who.ctx.familyId, faceId: id };
    await app.get(CropFace).run(job);
    const { pictureKey } = await face(who, p.id, id);
    const crops = (await jobsOf(who, CROP_FACE)).length;
    await turn(who, p.id, 90);
    const turned = await face(who, p.id, id);
    expect(turned.pictureKey).toBeNull();
    expectAt(turned, turnBox(LEFT, 90));
    expect((await jobsOf(who, CROP_FACE)).slice(crops)).toEqual([job]);
    await app.get(CropFace).run(job);
    // Browsers keep what a key gave them: the new picture has another, and the former is erased.
    const after = (await face(who, p.id, id)).pictureKey;
    expect(after).not.toBe(pictureKey);
    expect(await app.get<BlobStorage>(BLOB_STORAGE).head(after!)).not.toBeNull();
    expect(await parked(who)).toEqual([pictureKey]);
  });

  it('are not given a picture that was being cut out before the turn', async () => {
    const who = await newFamily().person();
    const p = await photo(who);
    const id = await seedFace(who, p.id, { box: LEFT, drawn: true });
    const job = { familyId: who.ctx.familyId, faceId: id };
    const storage = app.get<BlobStorage>(BLOB_STORAGE);
    const { put } = storage;
    storage.put = async (...args) => {
      storage.put = put;
      await storage.put(...args);
      await turn(who, p.id, 90);
    };
    await app.get(CropFace).run(job);
    expect((await face(who, p.id, id)).pictureKey).toBeNull();
    const [wrong, ...others] = await parked(who);
    expect([wrong, others]).toEqual([expect.stringContaining(id), []]);
    await app.get(CropFace).run(job);
    const { pictureKey } = await face(who, p.id, id);
    expect(pictureKey).not.toBeNull();
    expect(pictureKey).not.toBe(wrong);
  });

  it('of a document wait turned, and are not looked for', async () => {
    const who = await newFamily().person();
    const p = await photo(who);
    const id = await seedFace(who, p.id, { box: LOW });
    await inFamily(who, (trx) =>
      trx.updateTable('asset').set({ kind: 'document' }).where('id', '=', p.id).execute(),
    );
    const asked = (await jobsOf(who, FIND_FACES)).length;
    await turn(who, p.id, 90);
    expectAt(await face(who, p.id, id), turnBox(LOW, 90));
    expect(await jobsOf(who, FIND_FACES)).toHaveLength(asked);
  });

  it('of somebody else’s copy of the same file stay where they are', async () => {
    const family = newFamily();
    const who = await family.person();
    const other = await family.person();
    const p = await photo(who);
    const twin = await kit.seed(other, { blobId: p.blobId });
    const [mine, theirs] = await inFamily(who, async (trx) => {
      const { id: blobFaceId } = await trx
        .insertInto('blobFace')
        .values({
          ...{ familyId: who.ctx.familyId, blobId: p.blobId, ...MIDDLE, score: 0.9 },
          ...{ vector: Buffer.from(vector(1).buffer), model: engine.model, pictureKey: 'k' },
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const add = (assetId: string) =>
        trx
          .insertInto('face')
          .values({
            ...{ familyId: who.ctx.familyId, assetId, blobFaceId, ...MIDDLE },
            ...{ source: 'found', state: 'open' },
          })
          .returning('id')
          .executeTakeFirstOrThrow();
      return [await add(p.id), await add(twin.id)];
    });
    await turn(who, p.id, 180);
    expectAt(await face(who, p.id, mine.id), turnBox(MIDDLE, 180));
    const still = await face(who, twin.id, theirs.id);
    expectAt(still, MIDDLE);
    expect(still.blobFaceId).not.toBeNull();
  });
});
