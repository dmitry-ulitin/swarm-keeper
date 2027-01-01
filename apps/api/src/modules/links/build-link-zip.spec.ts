import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { type INestApplication, Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { fixture, withCopy } from '../assets/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type ZipEntry, storedKit, zipEntries } from '../exports/testing.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { BuildLinkZip } from './build-link-zip.js';
import { LinkZipService } from './link-zip.service.js';
import { type Person, linkKit, startLinksApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
let storage: BlobStorage;
const kit = linkKit(() => ({ app, db, auth }));
const { newFamily, seed, album, link, openLink, inFamily } = kit;
const stored = storedKit(() => app, kit.seed);

beforeAll(async () => {
  ({ app, db, auth } = await startLinksApp());
  storage = app.get<BlobStorage>(BLOB_STORAGE);
});
afterAll(() => app.close());

const FIRST = { retryCount: 0, retryLimit: 2 };
const LAST = { retryCount: 2, retryLimit: 2 };
const JPEG = { mime: 'image/jpeg' };

/** A family album with an open link. */
async function opened() {
  const family = newFamily();
  const author = await family.person();
  const { id: albumId } = await album(author, { title: 'Baikal' });
  const secret = await openLink(author, albumId);
  return { family, author, albumId, secret };
}

/** `count` stored photos of `who` in the album, `p0.jpg` the oldest. */
async function photos(who: Person, albumId: string, count: number) {
  const out: { id: string; bytes: Buffer }[] = [];
  for (let i = 0; i < count; i++) {
    const one = await stored(who, 'no-exif.jpg', {
      ...JPEG,
      name: `p${i}.jpg`,
      takenAtLocal: `2020-01-01T10:00:${String(i).padStart(2, '0')}`,
    });
    await link(who, albumId, one.id);
    out.push(one);
  }
  return out;
}

/** A friend asks for the ZIP; returns the job the worker gets. */
async function ask(who: Person, secret: string) {
  const { id } = await app.get(LinkZipService).prepare(secret);
  return { familyId: who.ctx.familyId, zipId: id! };
}

const rowOf = (who: Person, id: string) =>
  inFamily(who, (trx) =>
    trx.selectFrom('albumLinkZip').selectAll().where('id', '=', id).executeTakeFirst(),
  );

const entries = async (who: Person, id: string): Promise<ZipEntry[]> =>
  zipEntries(storage, (await rowOf(who, id))!.storageKey!);

const hide = (who: Person, assetId: string) =>
  inFamily(who, (trx) =>
    trx.updateTable('asset').set({ visibility: 'private' }).where('id', '=', assetId).execute(),
  );

/** A builder whose reads of storage go through `read`, and uploads through `put` if given. */
function builder(
  read: (key: string, n: number) => Promise<Readable>,
  put?: BlobStorage['putStream'],
): BuildLinkZip {
  let n = 0;
  const stub: BlobStorage = Object.create(storage, {
    read: { value: (key: string) => read(key, ++n) },
    ...(put && { putStream: { value: put } }),
  });
  return new BuildLinkZip(app.get(FamilyDb), stub);
}

/** Uploads as usual, noting the key, then does `after`. */
function noting(after: () => Promise<unknown> = async () => undefined) {
  const keys: string[] = [];
  const put: BlobStorage['putStream'] = async (key, body, type) => {
    keys.push(key);
    const done = await storage.putStream(key, body, type);
    await after();
    return done;
  };
  return { keys, put };
}

describe('BuildLinkZip', () => {
  it('packs what friends see, as it is shown', async () => {
    const { family, author, albumId, secret } = await opened();
    const other = await family.person();
    const add = async (who: Person, o: Parameters<typeof stored>[2], file = 'no-exif.jpg') => {
      const one = await stored(who, file, o);
      await link(who, albumId, one.id);
      return one;
    };
    const late = await add(author, {
      ...JPEG,
      name: 'IMG.jpg',
      takenAtLocal: '2021-01-01T10:00:00',
    });
    const heic = await add(
      author,
      { mime: 'image/heic', name: 'turned.heic', takenAtLocal: '2019-01-01T10:00:00' },
      'photo.heic',
    );
    const copy = await readFile(fixture('no-exif.jpg'));
    const { keys } = await withCopy(app, author.ctx, heic.id);
    await storage.put(keys[0]!, copy, 'image/jpeg');
    const early = await add(other, {
      ...JPEG,
      name: 'img.jpg',
      takenAtLocal: '2018-01-01T10:00:00',
    });
    await add(other, { ...JPEG, name: 'private.jpg', visibility: 'private' });
    await add(author, { ...JPEG, name: 'deleted.jpg', deleted: true });

    const job = await ask(author, secret);
    await app.get(BuildLinkZip).run(job, FIRST);

    const got = await entries(author, job.zipId);
    expect(got.map((e) => e.name)).toEqual(['img.jpg', 'turned.jpg', 'IMG (2).jpg']);
    expect(got[0]!.bytes.equals(early.bytes)).toBe(true);
    expect(got[1]!.bytes.equals(copy)).toBe(true);
    expect(got[2]!.bytes.equals(late.bytes)).toBe(true);
    const row = (await rowOf(author, job.zipId))!;
    expect(row).toMatchObject({ status: 'ready', done: 3, total: 3, skipped: 0 });
    expect(row.storageKey).toMatch(
      new RegExp(`^exports/${author.ctx.familyId}/link-${job.zipId}-[0-9a-f-]{36}\\.zip$`),
    );
    expect(Number(row.size)).toBe((await storage.head(row.storageKey!))!.size);
    expect(row.expiresAt!.getTime() - row.readyAt!.getTime()).toBe(7 * 86_400_000);
  });

  it('goes on when photos are only added', async () => {
    const { author, albumId, secret } = await opened();
    await photos(author, albumId, 2);
    const job = await ask(author, secret);
    await builder(async (key, n) => {
      if (n === 1) {
        const added = await stored(author, 'no-exif.jpg', { ...JPEG, name: 'new.jpg' });
        await link(author, albumId, added.id);
      }
      return storage.read(key);
    }).run(job, FIRST);
    expect(await rowOf(author, job.zipId)).toMatchObject({ status: 'ready', done: 2 });
    expect((await entries(author, job.zipId)).map((e) => e.name)).toEqual(['p0.jpg', 'p1.jpg']);
  });

  it('stops when a photo is hidden half way', async () => {
    const { author, albumId, secret } = await opened();
    const all = await photos(author, albumId, 12);
    const job = await ask(author, secret);
    const upload = noting();
    let reads = 0;
    await builder(async (key, n) => {
      reads = n;
      if (n === 5) await hide(author, all[0]!.id);
      return storage.read(key);
    }, upload.put).run(job, FIRST);
    expect(reads).toBe(10);
    expect(await rowOf(author, job.zipId)).toMatchObject({ status: 'outdated' });
    expect(upload.keys).toHaveLength(1);
    expect(await storage.head(upload.keys[0]!)).toBeNull();
  });

  it('does not hand out one that changed at the very end', async () => {
    const { author, albumId, secret } = await opened();
    const all = await photos(author, albumId, 2);
    const job = await ask(author, secret);
    const upload = noting(() => hide(author, all[1]!.id));
    await builder((key) => storage.read(key), upload.put).run(job, FIRST);
    expect(await rowOf(author, job.zipId)).toMatchObject({
      status: 'outdated',
      size: null,
      expiresAt: null,
    });
    expect(await storage.head(upload.keys[0]!)).toBeNull();
  });

  it('does not overwrite one marked outdated meanwhile', async () => {
    const { author, albumId, secret } = await opened();
    await photos(author, albumId, 2);
    const job = await ask(author, secret);
    const upload = noting(() =>
      inFamily(author, (trx) =>
        trx
          .updateTable('albumLinkZip')
          .set({ status: 'outdated' })
          .where('id', '=', job.zipId)
          .execute(),
      ),
    );
    await builder((key) => storage.read(key), upload.put).run(job, FIRST);
    expect(await rowOf(author, job.zipId)).toMatchObject({ status: 'outdated', size: null });
    expect(await storage.head(upload.keys[0]!)).toBeNull();
  });

  it('stops when the link is closed', async () => {
    const { author, albumId, secret } = await opened();
    await photos(author, albumId, 12);
    const job = await ask(author, secret);
    const upload = noting();
    await builder(async (key, n) => {
      if (n === 5) await author.del(`/albums/${albumId}/link`).expect(204);
      return storage.read(key);
    }, upload.put).run(job, LAST);
    expect(await rowOf(author, job.zipId)).toBeUndefined();
    expect(await storage.head(upload.keys[0]!)).toBeNull();
    // The job of a ZIP that is gone ends quietly too.
    await expect(app.get(BuildLinkZip).run(job, FIRST)).resolves.toBeUndefined();
    await expect(
      app.get(BuildLinkZip).run({ ...job, zipId: randomUUID() }, FIRST),
    ).resolves.toBeUndefined();
  });

  it('never deletes the ZIP a newer attempt finished', async () => {
    const { author, albumId, secret } = await opened();
    await photos(author, albumId, 3);
    const job = await ask(author, secret);
    await builder(async (key, n) => {
      if (n === 2) await app.get(BuildLinkZip).run(job, { retryCount: 1, retryLimit: 2 });
      return storage.read(key);
    }).run(job, FIRST);
    expect(await rowOf(author, job.zipId)).toMatchObject({ status: 'ready', done: 3 });
    expect(await entries(author, job.zipId)).toHaveLength(3);
  });

  it('skips a file whose bytes are gone', async () => {
    const { author, albumId, secret } = await opened();
    await photos(author, albumId, 1);
    const missing = await seed(author, { name: 'missing.jpg' });
    await link(author, albumId, missing.id);
    const job = await ask(author, secret);
    await app.get(BuildLinkZip).run(job, FIRST);
    expect(await rowOf(author, job.zipId)).toMatchObject({
      status: 'ready',
      done: 2,
      skipped: 1,
    });
    expect((await entries(author, job.zipId)).map((e) => e.name)).toEqual(['p0.jpg']);
  });

  it('fails after the last attempt and not before', async () => {
    const { author, albumId, secret } = await opened();
    await photos(author, albumId, 1);
    const job = await ask(author, secret);
    const broken = builder(async () => {
      throw new Error('network');
    });
    await expect(broken.run(job, FIRST)).rejects.toThrow('network');
    expect(await rowOf(author, job.zipId)).toMatchObject({ status: 'building' });
    await expect(broken.run(job, LAST)).resolves.toBeUndefined();
    const row = (await rowOf(author, job.zipId))!;
    expect(row.status).toBe('failed');
    expect(await storage.head(row.storageKey!)).toBeNull();
  });

  it('packs a photo whose name begins like a drive', async () => {
    const { author, albumId, secret } = await opened();
    const one = await stored(author, 'no-exif.jpg', { ...JPEG, name: 'B: day at the lake.jpg' });
    await link(author, albumId, one.id);
    const job = await ask(author, secret);
    await app.get(BuildLinkZip).run(job, LAST);
    expect(await rowOf(author, job.zipId)).toMatchObject({ status: 'ready' });
    expect((await entries(author, job.zipId)).map((e) => e.name)).toEqual([
      'B_ day at the lake.jpg',
    ]);
  });

  it('tells neither the log nor the queue what an unexpected error says', async () => {
    const { author, albumId, secret } = await opened();
    await photos(author, albumId, 1);
    const job = await ask(author, secret);
    const broken = builder(
      (key) => storage.read(key),
      () => {
        throw new TypeError('invalid path: holiday.jpg');
      },
    );
    const warn = vi.spyOn(Logger.prototype, 'warn');
    try {
      const thrown = await broken.run(job, FIRST).then(
        () => null,
        (error: Error) => error,
      );
      expect(thrown?.message).toBe('TypeError');
      expect(thrown?.cause).toBeUndefined();
      expect(thrown?.stack).not.toContain('holiday');
      await broken.run(job, LAST);
      expect(warn.mock.calls).toEqual([[`Link ZIP ${job.zipId}: TypeError`]]);
    } finally {
      warn.mockRestore();
    }
    expect(await rowOf(author, job.zipId)).toMatchObject({ status: 'failed' });
  });

  it('parks the object of an attempt that died before it was done', async () => {
    const { author, albumId, secret } = await opened();
    await photos(author, albumId, 1);
    const job = await ask(author, secret);
    const old = `exports/${author.ctx.familyId}/link-${job.zipId}-${randomUUID()}.zip`;
    await storage.put(old, new Uint8Array([80, 75, 5, 6]), 'application/zip');
    await inFamily(author, (trx) =>
      trx
        .updateTable('albumLinkZip')
        .set({ status: 'building', storageKey: old })
        .where('id', '=', job.zipId)
        .execute(),
    );
    await app.get(BuildLinkZip).run(job, FIRST);
    const parked = await inFamily(author, (trx) =>
      trx.selectFrom('orphanObject').select('id').where('storageKey', '=', old).execute(),
    );
    expect(parked).toHaveLength(1);
    const row = (await rowOf(author, job.zipId))!;
    expect(row).toMatchObject({ status: 'ready', done: 1 });
    expect(row.storageKey).not.toBe(old);
  });

  it('is not ready short of a photo that was hidden only while the list was read', async () => {
    const { author, albumId, secret } = await opened();
    const all = await photos(author, albumId, 2);
    const job = await ask(author, secret);
    const show = () =>
      inFamily(author, (trx) =>
        trx
          .updateTable('asset')
          .set({ visibility: 'family' })
          .where('id', '=', all[0]!.id)
          .execute(),
      );
    // The real database, with the photo hidden for the builder's second transaction: its list.
    const real = app.get(FamilyDb);
    let calls = 0;
    const familyDb: FamilyDb = Object.create(real, {
      run: {
        value: async (...args: Parameters<FamilyDb['run']>) => {
          if (++calls !== 2) return real.run(...args);
          await hide(author, all[0]!.id);
          const result = await real.run(...args);
          await show();
          return result;
        },
      },
    });
    await new BuildLinkZip(familyDb, storage).run(job, FIRST);
    expect(await rowOf(author, job.zipId)).toMatchObject({ status: 'outdated', size: null });
  });
});
