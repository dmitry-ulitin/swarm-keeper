import { readFile } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { fixture, withCopy } from '../assets/testing.js';
import { ExifToolHost, HEIF_DECODER, type HeifDecoder } from '../assets/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { BuildExport } from './build-export.js';
import {
  type ExportBody,
  type ZipEntry,
  exportRow,
  startExportsApp,
  storedKit,
  zipEntries,
} from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
let storage: BlobStorage;
const kit = peopleKit(() => ({ app, db, auth }));
const { newFamily, seed } = kit;
const stored = storedKit(() => app, kit.seed);

beforeAll(async () => {
  ({ app, db, auth } = await startExportsApp());
  storage = app.get<BlobStorage>(BLOB_STORAGE);
});
afterAll(() => app.close());

const FIRST = { retryCount: 0, retryLimit: 2 };
const LAST = { retryCount: 2, retryLimit: 2 };

async function ask(who: Person, assetIds: string[], format: 'original' | 'jpeg' = 'original') {
  return (await who.post('/exports', { assetIds, format }).expect(201)).body as ExportBody;
}

const jobOf = (who: Person, exportId: string) => ({
  familyId: who.ctx.familyId,
  userId: who.ctx.userId,
  exportId,
});

/** A BuildExport whose storage reads go through `wrap` (and uploads through `put`, if given). */
function builder(
  wrap: (key: string, n: number) => Promise<Readable>,
  put?: BlobStorage['putStream'],
): BuildExport {
  let n = 0;
  const stub: BlobStorage = Object.create(storage, {
    read: { value: (key: string) => wrap(key, ++n) },
    ...(put && { putStream: { value: put } }),
  });
  return new BuildExport(
    app.get(FamilyDb),
    stub,
    app.get(ExifToolHost),
    app.get<HeifDecoder>(HEIF_DECODER),
  );
}

/** The entries of an export's ZIP, in order. */
async function entries(who: Person, exportId: string): Promise<ZipEntry[]> {
  return zipEntries(storage, (await exportRow(app, who.ctx, exportId))!.storageKey!);
}

describe('BuildExport', () => {
  it('packs originals byte for byte, in timeline order, with capture times', async () => {
    const me = await newFamily().person();
    const late = await stored(me, 'no-exif.jpg', {
      mime: 'image/jpeg',
      takenAtLocal: '2020-01-02T10:00:00',
    });
    const early = await stored(me, 'clip.mp4', {
      mime: 'video/mp4',
      kind: 'video',
      takenAtLocal: '1975-05-01T08:30:00',
    });
    const made = await ask(me, [late.id, early.id]);
    await app.get(BuildExport).run(jobOf(me, made.id), FIRST);

    const got = await entries(me, made.id);
    expect(got.map((e) => e.name)).toEqual(['clip.mp4', 'no-exif.jpg']);
    expect(got[0]!.bytes.equals(early.bytes)).toBe(true);
    expect(got[1]!.bytes.equals(late.bytes)).toBe(true);
    expect(got[0]!.time.getFullYear()).toBe(1975);
    expect(got[1]!.time.getTime()).toBe(new Date(2020, 0, 2, 10, 0, 0).getTime());
    const row = (await me.get(`/exports/${made.id}`).expect(200)).body as ExportBody;
    expect(row).toMatchObject({ status: 'ready', done: 2, total: 2, skipped: 0, keptOriginal: 0 });
    expect(row.size).toBeGreaterThan(late.bytes.length + early.bytes.length);
    expect(new Date(row.expiresAt!).getTime() - new Date(row.readyAt!).getTime()).toBe(
      7 * 86_400_000,
    );
  });

  it('packs JPEG mode: HEIC becomes .jpg, JPEG and video stay', async () => {
    const me = await newFamily().person();
    const heic = await stored(me, 'photo.heic', { mime: 'image/heic' });
    const jpeg = await stored(me, 'no-exif.jpg', { mime: 'image/jpeg' });
    const video = await stored(me, 'clip.mp4', { mime: 'video/mp4', kind: 'video' });
    const made = await ask(me, [heic.id, jpeg.id, video.id], 'jpeg');
    await app.get(BuildExport).run(jobOf(me, made.id), FIRST);

    const got = await entries(me, made.id);
    expect(got.map((e) => e.name).sort()).toEqual(['clip.mp4', 'no-exif.jpg', 'photo.jpg']);
    const converted = got.find((e) => e.name === 'photo.jpg')!;
    expect(converted.bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(got.find((e) => e.name === 'no-exif.jpg')!.bytes.equals(jpeg.bytes)).toBe(true);
    expect(got.find((e) => e.name === 'clip.mp4')!.bytes.equals(video.bytes)).toBe(true);
  });

  describe('a corrected picture (A8c)', () => {
    /** A HEIC shown as its corrected copy, whose bytes are those of a JPEG. */
    async function turned(who: Person) {
      const heic = await stored(who, 'photo.heic', { mime: 'image/heic' });
      const copy = await readFile(fixture('no-exif.jpg'));
      const { keys } = await withCopy(app, who.ctx, heic.id);
      await storage.put(keys[0]!, copy, 'image/jpeg');
      return { ...heic, copy, copyKey: keys[0]! };
    }

    it('originals are what was uploaded, and are counted so', async () => {
      const me = await newFamily().person();
      const photo = await turned(me);
      const asked = await me.post('/exports/estimate', { assetIds: [photo.id] }).expect(200);
      expect(asked.body).toEqual({ items: 1, bytes: photo.bytes.length });
      const made = await ask(me, [photo.id]);
      expect(Number((await exportRow(app, me.ctx, made.id))!.bytes)).toBe(photo.bytes.length);
      await app.get(BuildExport).run(jobOf(me, made.id), FIRST);
      const got = await entries(me, made.id);
      expect(got.map((e) => e.name)).toEqual(['photo.heic']);
      expect(got[0]!.bytes.equals(photo.bytes)).toBe(true);
    });

    it('JPEG takes the corrected copy, under a name that says JPEG', async () => {
      const me = await newFamily().person();
      const photo = await turned(me);
      const made = await ask(me, [photo.id], 'jpeg');
      await app.get(BuildExport).run(jobOf(me, made.id), FIRST);
      const got = await entries(me, made.id);
      expect(got.map((e) => e.name)).toEqual(['photo.jpg']);
      expect(got[0]!.bytes.equals(photo.copy)).toBe(true);
    });

    it('a copy replaced while the ZIP is built: the one shown now is packed', async () => {
      const me = await newFamily().person();
      const photo = await turned(me);
      const made = await ask(me, [photo.id], 'jpeg');
      await builder(async (key, n) => {
        if (n > 1) return storage.read(key);
        // Turned back meanwhile: the asset shows the uploaded file, and the copy is gone.
        await app.get(FamilyDb).run(me.ctx, (trx) =>
          trx
            .updateTable('asset')
            .set({ blobId: sql<string>`original_blob_id`, originalBlobId: null, edits: null })
            .where('id', '=', photo.id)
            .execute(),
        );
        await storage.delete(photo.copyKey);
        return storage.read(key);
      }).run(jobOf(me, made.id), FIRST);
      expect(await exportRow(app, me.ctx, made.id)).toMatchObject({ status: 'ready', skipped: 0 });
      const got = await entries(me, made.id);
      expect(got.map((e) => e.name)).toEqual(['photo.jpg']);
      expect(got[0]!.bytes.length).toBeGreaterThan(photo.copy.length);
    });
  });

  it('a file that fails conversion goes as its original and is counted', async () => {
    const me = await newFamily().person();
    const bad = await stored(me, 'corrupt.jpg', { mime: 'image/heic', name: 'bad.heic' });
    const made = await ask(me, [bad.id], 'jpeg');
    await app.get(BuildExport).run(jobOf(me, made.id), FIRST);
    const got = await entries(me, made.id);
    expect(got.map((e) => e.name)).toEqual(['bad.heic']);
    expect(got[0]!.bytes.equals(bad.bytes)).toBe(true);
    expect((await exportRow(app, me.ctx, made.id))?.keptOriginal).toBe(1);
  });

  it('a file made private or trashed after the request is skipped', async () => {
    const f = newFamily();
    const owner = await f.person();
    const me = await f.person();
    const kept = await stored(owner, 'no-exif.jpg', { mime: 'image/jpeg', name: 'kept.jpg' });
    const hidden = await stored(owner, 'no-exif.jpg', { mime: 'image/jpeg', name: 'hidden.jpg' });
    const gone = await stored(owner, 'no-exif.jpg', { mime: 'image/jpeg', name: 'gone.jpg' });
    const made = await ask(me, [kept.id, hidden.id, gone.id]);
    await app.get(FamilyDb).run(owner.ctx, async (trx) => {
      await trx
        .updateTable('asset')
        .set({ visibility: 'private' })
        .where('id', '=', hidden.id)
        .execute();
      await trx
        .updateTable('asset')
        .set({ deletedAt: new Date(), deletedBy: owner.ctx.userId })
        .where('id', '=', gone.id)
        .execute();
    });
    await app.get(BuildExport).run(jobOf(me, made.id), FIRST);
    expect((await entries(me, made.id)).map((e) => e.name)).toEqual(['kept.jpg']);
    expect(await exportRow(app, me.ctx, made.id)).toMatchObject({
      status: 'ready',
      skipped: 2,
      done: 3,
    });
  });

  it('equal names get (2), and unsafe names are cleaned', async () => {
    const me = await newFamily().person();
    const a = await stored(me, 'no-exif.jpg', { mime: 'image/jpeg', name: 'IMG.jpg' });
    const b = await stored(me, 'no-exif.jpg', { mime: 'image/jpeg', name: 'img.JPG' });
    const c = await stored(me, 'no-exif.jpg', { mime: 'image/jpeg', name: '../../etc/x.jpg' });
    const made = await ask(me, [a.id, b.id, c.id]);
    await app.get(BuildExport).run(jobOf(me, made.id), FIRST);
    expect((await entries(me, made.id)).map((e) => e.name).sort()).toEqual(
      ['IMG.jpg', 'etc_x.jpg', 'img (2).JPG'].sort(),
    );
  });

  it('a HEIC and a JPEG of the same base name stay distinct in JPEG mode', async () => {
    const me = await newFamily().person();
    const heic = await stored(me, 'photo.heic', { mime: 'image/heic', name: 'IMG_1.HEIC' });
    const jpeg = await stored(me, 'no-exif.jpg', { mime: 'image/jpeg', name: 'IMG_1.jpg' });
    const made = await ask(me, [heic.id, jpeg.id], 'jpeg');
    await app.get(BuildExport).run(jobOf(me, made.id), FIRST);
    expect((await entries(me, made.id)).map((e) => e.name).sort()).toEqual([
      'IMG_1 (2).jpg',
      'IMG_1.jpg',
    ]);
  });

  it('a source missing from storage is skipped', async () => {
    const me = await newFamily().person();
    const there = await stored(me, 'no-exif.jpg', { mime: 'image/jpeg' });
    const missing = await seed(me, { name: 'missing.jpg' });
    const made = await ask(me, [there.id, missing.id]);
    await app.get(BuildExport).run(jobOf(me, made.id), FIRST);
    expect((await entries(me, made.id)).map((e) => e.name)).toEqual(['no-exif.jpg']);
    expect((await exportRow(app, me.ctx, made.id))?.skipped).toBe(1);
  });

  it('a photo dated before 1970 is packed, its time held at 1970', async () => {
    const me = await newFamily().person();
    const old = await stored(me, 'no-exif.jpg', {
      mime: 'image/jpeg',
      takenAtLocal: '1965-05-01T08:30:00',
    });
    const made = await ask(me, [old.id]);
    await app.get(BuildExport).run(jobOf(me, made.id), FIRST);
    const got = await entries(me, made.id);
    expect(got).toHaveLength(1);
    expect(got[0]!.bytes.equals(old.bytes)).toBe(true);
    expect(got[0]!.time.getTime()).toBe(0);
    expect((await exportRow(app, me.ctx, made.id))?.status).toBe('ready');
  });

  it('an upload that fails mid-build ends the attempt instead of hanging', async () => {
    const me = await newFamily().person();
    const ids: string[] = [];
    // 340 kB: more than the streams between the files and storage buffer.
    for (let i = 0; i < 10; i++) {
      ids.push((await stored(me, 'ocr-photo.jpg', { mime: 'image/jpeg', name: `u${i}.jpg` })).id);
    }
    const made = await ask(me, ids);
    // Storage takes the first chunk, then stops reading and fails, as S3 does after its retries.
    const failing: BlobStorage['putStream'] = (_key, body) =>
      new Promise((_resolve, reject) => {
        body.once('data', () => {
          body.pause();
          setTimeout(() => reject(new Error('s3 down')), 50);
        });
      });
    await builder((key) => storage.read(key), failing).run(jobOf(me, made.id), LAST);
    expect(await exportRow(app, me.ctx, made.id)).toMatchObject({
      status: 'failed',
      error: 'STORAGE_FAILED',
    });
  }, 20_000);

  it('an older attempt still running never deletes the ZIP a newer one finished', async () => {
    const me = await newFamily().person();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      ids.push((await stored(me, 'no-exif.jpg', { mime: 'image/jpeg', name: `o${i}.jpg` })).id);
    }
    const made = await ask(me, ids);
    // Attempt 1 overruns its expiry; pg-boss starts attempt 2 elsewhere, which finishes first.
    await builder(async (key, n) => {
      if (n === 2) {
        await app.get(BuildExport).run(jobOf(me, made.id), { retryCount: 1, retryLimit: 2 });
      }
      return storage.read(key);
    }).run(jobOf(me, made.id), FIRST);
    expect(await exportRow(app, me.ctx, made.id)).toMatchObject({ status: 'ready', done: 4 });
    expect(await entries(me, made.id)).toHaveLength(4);
  });

  it('an attempt whose job expired stops between files and leaves nothing', async () => {
    const me = await newFamily().person();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      ids.push((await stored(me, 'no-exif.jpg', { mime: 'image/jpeg', name: `x${i}.jpg` })).id);
    }
    const made = await ask(me, ids);
    const expiry = new AbortController();
    await builder(async (key, n) => {
      if (n === 2) expiry.abort();
      return storage.read(key);
    }).run(jobOf(me, made.id), { ...LAST, signal: expiry.signal });
    const row = await exportRow(app, me.ctx, made.id);
    expect(row).toMatchObject({ status: 'failed', error: 'PROCESSING_FAILED' });
    expect(await storage.head(row!.storageKey!)).toBeNull();
  });

  it('cancel mid-build leaves no ZIP and status cancelled', async () => {
    const me = await newFamily().person();
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      ids.push((await stored(me, 'no-exif.jpg', { mime: 'image/jpeg', name: `p${i}.jpg` })).id);
    }
    const made = await ask(me, ids);
    await builder(async (key, n) => {
      if (n === 12) await me.del(`/exports/${made.id}`).expect(204);
      return storage.read(key);
    }).run(jobOf(me, made.id), FIRST);
    const row = await exportRow(app, me.ctx, made.id);
    expect(row?.status).toBe('cancelled');
    expect(row?.storageKey).toMatch(new RegExp(`^exports/${me.ctx.familyId}/${made.id}-`));
    expect(await storage.head(row!.storageKey!)).toBeNull();
    await me.get(`/exports/${made.id}/file`).expect(409);
  });

  it('a second attempt starts over', async () => {
    const me = await newFamily().person();
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      ids.push((await stored(me, 'no-exif.jpg', { mime: 'image/jpeg', name: `q${i}.jpg` })).id);
    }
    const made = await ask(me, ids);
    await expect(
      builder(async (key, n) => {
        if (n === 5) throw new Error('network');
        return storage.read(key);
      }).run(jobOf(me, made.id), FIRST),
    ).rejects.toThrow('network');
    await app.get(BuildExport).run(jobOf(me, made.id), { retryCount: 1, retryLimit: 2 });
    const got = await entries(me, made.id);
    expect(got).toHaveLength(8);
    expect(new Set(got.map((e) => e.name)).size).toBe(8);
    expect(await exportRow(app, me.ctx, made.id)).toMatchObject({ status: 'ready', done: 8 });
  });

  it('the last failed attempt marks the export failed', async () => {
    const me = await newFamily().person();
    const one = await stored(me, 'no-exif.jpg', { mime: 'image/jpeg' });
    const made = await ask(me, [one.id]);
    await builder(async () => {
      throw new Error('network');
    }).run(jobOf(me, made.id), LAST);
    expect(await exportRow(app, me.ctx, made.id)).toMatchObject({
      status: 'failed',
      error: 'STORAGE_FAILED',
    });
  });

  it('a requester who left the family gets NOT_A_MEMBER', async () => {
    const f = newFamily();
    const me = await f.person();
    const one = await stored(me, 'no-exif.jpg', { mime: 'image/jpeg' });
    const made = await ask(me, [one.id]);
    await db
      .deleteFrom('member')
      .where('organizationId', '=', me.ctx.familyId)
      .where('userId', '=', me.ctx.userId)
      .execute();
    await app.get(BuildExport).run(jobOf(me, made.id), FIRST);
    expect(await exportRow(app, me.ctx, made.id)).toMatchObject({
      status: 'failed',
      error: 'NOT_A_MEMBER',
    });
  });

  it('a cancelled or deleted export is left alone', async () => {
    const me = await newFamily().person();
    const one = await stored(me, 'no-exif.jpg', { mime: 'image/jpeg' });
    const made = await ask(me, [one.id]);
    await me.del(`/exports/${made.id}`).expect(204);
    await app.get(BuildExport).run(jobOf(me, made.id), FIRST);
    expect((await exportRow(app, me.ctx, made.id))?.status).toBe('cancelled');
    await app.get(BuildExport).run({ ...jobOf(me, made.id), exportId: crypto.randomUUID() }, FIRST);
  });
});
