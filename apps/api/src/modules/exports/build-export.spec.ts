import { readFile } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import type { INestApplication } from '@nestjs/common';
import yauzl from 'yauzl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { fixture } from '../assets/testing.js';
import { ExifToolHost, HEIF_DECODER, type HeifDecoder } from '../assets/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { BuildExport } from './build-export.js';
import { type ExportBody, exportRow, startExportsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
let storage: BlobStorage;
const { newFamily, seed } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startExportsApp());
  storage = app.get<BlobStorage>(BLOB_STORAGE);
});
afterAll(() => app.close());

const FIRST = { retryCount: 0, retryLimit: 2 };
const LAST = { retryCount: 2, retryLimit: 2 };

/** A seeded asset whose bytes are a fixture, stored where its blob says. */
async function stored(
  who: Person,
  file: string,
  o: Parameters<typeof seed>[1] & { mime: string },
): Promise<{ id: string; bytes: Buffer }> {
  const bytes = await readFile(fixture(file));
  const { id, blobId } = await seed(who, { name: file, size: bytes.length, ...o });
  const blob = await app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('blob')
        .select('storageKey')
        .where('id', '=', blobId)
        .executeTakeFirstOrThrow(),
    );
  await storage.put(blob.storageKey, bytes, o.mime);
  return { id, bytes };
}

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

interface Entry {
  name: string;
  bytes: Buffer;
  time: Date;
}

/** The entries of an export's ZIP, in order. */
async function entries(who: Person, exportId: string): Promise<Entry[]> {
  const row = await exportRow(app, who.ctx, exportId);
  const body = await storage.read(row!.storageKey!);
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(chunk as Buffer);
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.fromBuffer(Buffer.concat(chunks), { lazyEntries: true }, (e, z) =>
      e ? reject(e) : resolve(z),
    ),
  );
  const out: Entry[] = [];
  await new Promise<void>((resolve, reject) => {
    zip.on('entry', (entry: yauzl.Entry) => {
      zip.openReadStream(entry, (e, stream) => {
        if (e) return reject(e);
        const parts: Buffer[] = [];
        stream.on('data', (c: Buffer) => parts.push(c));
        stream.on('end', () => {
          out.push({
            name: entry.fileName,
            bytes: Buffer.concat(parts),
            time: entry.getLastModDate(),
          });
          zip.readEntry();
        });
      });
    });
    zip.on('end', resolve);
    zip.on('error', reject);
    zip.readEntry();
  });
  return out;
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
