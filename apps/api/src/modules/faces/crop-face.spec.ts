import { buffer } from 'node:stream/consumers';
import type { INestApplication } from '@nestjs/common';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import { ProcessBlob } from '../assets/process-blob.js';
import { purgeAssets } from '../assets/trash/purge.service.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { CropFace, facePicture, pictureSquare } from './crop-face.js';
import { FakeEngine, faceKit } from './testing.js';

describe('the square a face is shown in', () => {
  const photo = { width: 1000, height: 800 };

  it('is 1.6 times the longer side, around the centre', () => {
    expect(pictureSquare({ x: 0.4, y: 0.4, w: 0.1, h: 0.25 }, photo)).toEqual({
      left: 290,
      top: 260,
      side: 320,
    });
  });

  it('is moved inside the photo, and is never larger than it', () => {
    expect(pictureSquare({ x: 0, y: 0, w: 0.1, h: 0.125 }, photo)).toEqual({
      left: 0,
      top: 0,
      side: 160,
    });
    expect(pictureSquare({ x: 0.9, y: 0.875, w: 0.1, h: 0.125 }, photo)).toEqual({
      left: 840,
      top: 640,
      side: 160,
    });
    expect(pictureSquare({ x: 0, y: 0, w: 1, h: 1 }, photo)).toEqual({
      left: 100,
      top: 0,
      side: 800,
    });
  });

  it('is taken from that place', async () => {
    // Black but for a white square where the face is.
    const data = new Uint8Array(100 * 80 * 3);
    for (let y = 40; y < 80; y++) data.fill(255, (y * 100 + 60) * 3, (y * 100 + 100) * 3);
    const picture = await facePicture(
      { data, width: 100, height: 80 },
      { x: 0.7, y: 0.625, w: 0.2, h: 0.25 },
    );
    const { width, height, format } = await sharp(picture).metadata();
    expect([width, height, format]).toEqual([256, 256, 'webp']);
    const { channels } = await sharp(picture).stats();
    expect(channels[0].min).toBeGreaterThan(240);
  });
});

describe('CropFace', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let storage: BlobStorage;
  const kit = faceKit(() => ({ app, db, auth }));
  const { newFamily, seedFace, upload } = kit;

  beforeAll(async () => {
    ({ app, db, auth } = await kit.startFacesApp({ engine: new FakeEngine() }));
    storage = app.get(BLOB_STORAGE);
  });
  afterAll(() => app.close());

  async function drawn() {
    const a = await newFamily().person();
    const p = await upload(a, 'exif-orient6.jpg');
    await app.get(ProcessBlob).run({ familyId: a.ctx.familyId, blobId: p.blobId });
    const faceId = await seedFace(a, p.id, { drawn: true });
    return { a, p, faceId, job: { familyId: a.ctx.familyId, faceId } };
  }
  const keyOf = async (who: Person, faceId: string) =>
    (
      await app
        .get(FamilyDb)
        .run(who.ctx, (trx) =>
          trx.selectFrom('face').select('pictureKey').where('id', '=', faceId).executeTakeFirst(),
        )
    )?.pictureKey;
  const orphans = async (who: Person) =>
    (
      await app
        .get(FamilyDb)
        .run(who.ctx, (trx) => trx.selectFrom('orphanObject').select('storageKey').execute())
    ).map((r) => r.storageKey);

  it('gives a drawn face its picture, once', async () => {
    const { a, faceId, job } = await drawn();
    await app.get(CropFace).run(job);
    const key = await keyOf(a, faceId);
    expect(key).toBe(`families/${a.ctx.familyId}/faces/${faceId}-0.webp`);
    const picture = await sharp(await buffer(await storage.read(key!))).metadata();
    expect(picture).toMatchObject({ format: 'webp', width: 256, height: 256 });
    await app.get(CropFace).run(job);
    expect(await keyOf(a, faceId)).toBe(key);
    expect(await orphans(a)).toEqual([]);
  });

  it('tells whoever has the photo that the picture is there', async () => {
    const { a, p, job } = await drawn();
    const updatedAt = () =>
      app
        .get(FamilyDb)
        .run(a.ctx, (trx) =>
          trx
            .selectFrom('asset')
            .select('updatedAt')
            .where('id', '=', p.id)
            .executeTakeFirstOrThrow(),
        );
    const before = await updatedAt();
    await app.get(CropFace).run(job);
    expect((await updatedAt()).updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
  });

  it('parks the picture of a face deleted meanwhile', async () => {
    const { a, p, job } = await drawn();
    const put = storage.put.bind(storage);
    let written = '';
    storage.put = async (key, bytes, mime) => {
      await put(key, bytes, mime);
      written = key;
      await app.get(FamilyDb).run(a.ctx, async (trx) => {
        await trx
          .updateTable('asset')
          .set({ deletedAt: new Date() })
          .where('id', '=', p.id)
          .execute();
        await purgeAssets(trx, a.ctx.familyId, null, [p.id], app.get(JobsService));
      });
    };
    try {
      await app.get(CropFace).run(job);
    } finally {
      storage.put = put;
    }
    expect(await orphans(a)).toContain(written);
    await expect(app.get(CropFace).run(job)).resolves.toBeUndefined();
  });

  it('leaves a found face alone', async () => {
    const a = await newFamily().person();
    const p = await upload(a, 'exif-orient6.jpg');
    const faceId = await seedFace(a, p.id);
    await app.get(CropFace).run({ familyId: a.ctx.familyId, faceId });
    expect(await keyOf(a, faceId)).toBeNull();
  });
});
