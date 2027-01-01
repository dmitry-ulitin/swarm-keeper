import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Database, unlessDeadlocked } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { clientIp } from '../identity/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Seed } from '../assets/people.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { withCopy } from '../assets/testing.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import type { GuestZip } from './link-zip.service.js';
import { type Person, linkKit, startLinksApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, album, link, openLink, seedZip, inFamily } = linkKit(() => ({
  app,
  db,
  auth,
}));

beforeAll(async () => {
  ({ app, db, auth } = await startLinksApp());
});
afterAll(() => app.close());

const GiB = 2 ** 30;
const HOUR = 3_600_000;
const NOT_FOUND = { code: 'NOT_FOUND', params: {} };

/** A request of somebody without a session. */
const guest = (method: 'get' | 'post', path: string) =>
  request(app.getHttpServer())[method](path).set('x-forwarded-for', clientIp());

const ask = async (secret: string) => {
  const res = await guest('post', `/links/${secret}/zip`).expect(200);
  expect(res.headers['cache-control']).toBe('no-store');
  expect(res.headers['referrer-policy']).toBe('no-referrer');
  return res.body as GuestZip;
};

const refused = async (secret: string) =>
  (await guest('post', `/links/${secret}/zip`).expect(422)).body as object;

const zip = async (secret: string, id: string) =>
  (await guest('get', `/links/${secret}/zip/${id}`).expect(200)).body as GuestZip;

const fileOf = (secret: string, id: string) => guest('get', `/links/${secret}/zip/${id}/file`);

const notReady = async (secret: string, id: string) => {
  const res = await fileOf(secret, id).expect(409);
  expect(res.body).toEqual({ code: 'EXPORT_NOT_READY', params: {} });
};

const outOfReach = async (secret: string, id: string) => {
  for (const path of [`/links/${secret}/zip/${id}`, `/links/${secret}/zip/${id}/file`]) {
    const res = await guest('get', path).expect(404);
    expect(res.body).toEqual(NOT_FOUND);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  }
};

/** A family album with an open link and one photo in it. */
async function opened(o: Seed = {}) {
  const family = newFamily();
  const author = await family.person();
  const { id: albumId } = await album(author, { title: 'Baikal' });
  const first = await add(author, albumId, o);
  const secret = await openLink(author, albumId);
  return { family, author, albumId, secret, first };
}

async function add(who: Person, albumId: string, o: Seed = {}) {
  const asset = await seed(who, o);
  await link(who, albumId, asset.id);
  return asset;
}

const hide = (who: Person, assetId: string) =>
  inFamily(who, (trx) =>
    trx.updateTable('asset').set({ visibility: 'private' }).where('id', '=', assetId).execute(),
  );

const rows = (who: Person) =>
  inFamily(who, (trx) =>
    trx
      .selectFrom('albumLinkZip')
      .selectAll()
      .where('familyId', '=', who.ctx.familyId)
      .orderBy('id')
      .execute(),
  );

/** The row as the worker would leave it. */
const setRow = (
  who: Person,
  id: string,
  values: {
    status: 'building' | 'ready' | 'failed';
    done?: number;
    size?: number;
    storageKey?: string;
    expiresAt?: Date;
  },
) =>
  inFamily(who, (trx) =>
    trx.updateTable('albumLinkZip').set(values).where('id', '=', id).execute(),
  );

const finish = (who: Person, id: string) =>
  setRow(who, id, {
    ...{ status: 'ready', done: 1, size: 5, storageKey: `test/zip-${id}` },
    expiresAt: new Date(Date.now() + HOUR),
  });

const jobs = (who: Person) =>
  sql<{ name: string; data: object; retryLimit: number }>`
    select name, data, retry_limit as "retryLimit" from pgboss.job
    where data->>'familyId' = ${who.ctx.familyId} and name like 'link.%'`
    .execute(db)
    .then((r) => r.rows);

describe('the ZIP of a shared album', () => {
  it('makes one ZIP for two who ask at once', async () => {
    const { author, secret } = await opened();
    const [a, b] = await Promise.all([ask(secret), ask(secret)]);
    expect(a).toEqual({
      ...{ id: expect.any(String), status: 'queued', done: 0, total: 1, size: null },
    });
    expect(b).toEqual(a);
    expect(await rows(author)).toMatchObject([{ id: a.id }]);
    expect(await jobs(author)).toMatchObject([
      { name: 'link.zip', retryLimit: 2, data: { familyId: author.ctx.familyId, zipId: a.id } },
    ]);
  });

  it('makes one for many who ask at once while others look', async () => {
    const { author, secret } = await opened();
    const answers = await Promise.all([
      ...Array.from({ length: 4 }, () => ask(secret)),
      ...Array.from({ length: 4 }, () => guest('get', `/links/${secret}/items`).expect(200)),
    ]);
    const ids = new Set(answers.slice(0, 4).map((answer) => (answer as GuestZip).id));
    expect(ids.size).toBe(1);
    expect(await rows(author)).toHaveLength(1);
  });

  it('a friend who asks while everything is made private finds nothing', async () => {
    const { author, albumId, secret } = await opened();
    const { familyId } = author.ctx;
    let answer: Promise<{ status: number; body: unknown }> | undefined;
    // As "Make private" in the invitation: the family's row first, which the new ZIP's row refers
    // to, and the link last, which whoever asks for a ZIP holds. One of the two has to give way.
    await unlessDeadlocked(() =>
      inFamily(author, async (trx) => {
        await trx
          .selectFrom('organization')
          .select('id')
          .where('id', '=', familyId)
          .forUpdate()
          .execute();
        answer ??= guest('post', `/links/${secret}/zip`).then(({ status, body }) => ({
          status,
          body,
        }));
        await vi.waitFor(async () => {
          const { rows } = await sql`select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`.execute(db);
          expect(rows).toHaveLength(1);
        });
        await trx.deleteFrom('albumLink').where('albumId', '=', albumId).execute();
      }),
    );
    expect(await answer).toEqual({ status: 404, body: NOT_FOUND });
  });

  it('sends a large one to its own queue', async () => {
    const { author, secret } = await opened({ size: 3 * GiB });
    await ask(secret);
    expect(await jobs(author)).toMatchObject([{ name: 'link.zip-large' }]);
  });

  it('gives a ready one to the next friend', async () => {
    const { author, secret } = await opened();
    const { id } = await ask(secret);
    await finish(author, id!);
    expect(await ask(secret)).toEqual({ id, status: 'ready', done: 1, total: 1, size: 5 });
    expect(await jobs(author)).toHaveLength(1);
  });

  it.each([
    ['added', (who: Person, albumId: string) => add(who, albumId)],
    [
      'removed',
      (who: Person, _: string, assetId: string) =>
        inFamily(who, (trx) =>
          trx.deleteFrom('albumAsset').where('assetId', '=', assetId).execute(),
        ),
    ],
    ['hidden', (who: Person, _: string, assetId: string) => hide(who, assetId)],
    ['turned', (who: Person, _: string, assetId: string) => withCopy(app, who.ctx, assetId)],
  ])('makes a new one after a photo was %s', async (_, change) => {
    const { author, albumId, secret, first } = await opened();
    await add(author, albumId);
    const old = await ask(secret);
    await finish(author, old.id!);
    await change(author, albumId, first.id);
    const made = await ask(secret);
    expect(made).toMatchObject({ status: 'queued' });
    expect(made.id).not.toBe(old.id);
    expect(await jobs(author)).toHaveLength(2);
  });

  it('lets who waited have it without what was added', async () => {
    const { author, albumId, secret } = await opened();
    const { id } = await ask(secret);
    await setRow(author, id!, { status: 'building' });
    await add(author, albumId);
    expect(await ask(secret)).toEqual({
      ...{ id: null, status: 'waiting', done: 0, total: 1, size: null },
    });
    expect(await zip(secret, id!)).toMatchObject({ id, status: 'building' });
    await notReady(secret, id!);
    expect(await rows(author)).toHaveLength(1);

    await app
      .get<BlobStorage>(BLOB_STORAGE)
      .put(`test/zip-${id}`, Buffer.from('a zip'), 'application/zip');
    await finish(author, id!);
    expect(await zip(secret, id!)).toEqual({ id, status: 'ready', done: 1, total: 1, size: 5 });
    const res = await fileOf(secret, id!).expect(302);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    const url = res.headers['location']!;
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('3600');
    const file = await fetch(url);
    expect(file.headers.get('content-type')).toBe('application/zip');
    expect(file.headers.get('content-disposition')).toContain('attachment; filename="Baikal.zip"');
    expect(await file.text()).toBe('a zip');
  });

  it('goes by the title the album has now', async () => {
    const { author, albumId, secret } = await opened();
    const { id } = await ask(secret);
    await finish(author, id!);
    await author.patch(`/albums/${albumId}`, { title: 'Lake/2026' }).expect(200);
    // The same files: still the ZIP made before.
    expect(await ask(secret)).toMatchObject({ id, status: 'ready' });
    const res = await fileOf(secret, id!).expect(302);
    const sent = new URL(res.headers['location']!).searchParams.get('response-content-disposition');
    expect(sent).toContain('attachment; filename="Lake_2026.zip"');
  });

  it('takes back a ready one with a photo that was hidden since', async () => {
    const { author, albumId, secret, first } = await opened();
    await add(author, albumId);
    const { id } = await ask(secret);
    await finish(author, id!);
    await hide(author, first.id);
    expect(await zip(secret, id!)).toMatchObject({ id, status: 'outdated', size: null });
    await notReady(secret, id!);
    const made = await ask(secret);
    expect(made).toMatchObject({ status: 'queued', total: 1 });
    expect(made.id).not.toBe(id);
    expect(await zip(secret, id!)).toMatchObject({ status: 'outdated' });
  });

  it('gives up one being made with a photo that was hidden since', async () => {
    const { author, albumId, secret, first } = await opened();
    await add(author, albumId);
    const { id } = await ask(secret);
    await setRow(author, id!, { status: 'building' });
    await hide(author, first.id);
    expect(await zip(secret, id!)).toMatchObject({ status: 'outdated' });
    const made = await ask(secret);
    expect(made).toMatchObject({ status: 'queued', total: 1 });
    expect(await rows(author)).toMatchObject([
      { id, status: 'outdated' },
      { id: made.id, status: 'queued' },
    ]);
  });

  it('is out of reach with another or a closed link', async () => {
    const { author, albumId, secret } = await opened();
    const other = await opened();
    const id = await seedZip(author, albumId, { storageKey: 'test/zip' });
    await outOfReach(other.secret, id);
    await outOfReach('a'.repeat(32), id);
    await outOfReach(secret, '00000000-0000-7000-8000-000000000000');
    await outOfReach(secret, 'x');
    await author.del(`/albums/${albumId}/link`).expect(204);
    await outOfReach(secret, id);
    const res = await guest('post', `/links/${secret}/zip`).expect(404);
    expect(res.body).toEqual(NOT_FOUND);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });

  it('forgets an expired one', async () => {
    const { author, albumId, secret, first } = await opened();
    const id = await seedZip(author, albumId, {
      files: [`${first.id}:${first.blobId}`],
      storageKey: 'test/zip',
      expiresAt: new Date(Date.now() - HOUR),
    });
    await outOfReach(secret, id);
    const made = await ask(secret);
    expect(made).toMatchObject({ status: 'queued' });
    expect(made.id).not.toBe(id);
  });

  it('refuses an empty and a too large album', async () => {
    const { author, albumId, secret } = await opened({ size: 50 * GiB });
    await add(author, albumId, { size: 1 });
    expect(await refused(secret)).toEqual({
      code: 'EXPORT_TOO_LARGE',
      params: { maxItems: 5000, maxBytes: 50 * GiB },
    });
    await inFamily(author, (trx) =>
      trx.updateTable('asset').set({ visibility: 'private' }).execute(),
    );
    expect(await refused(secret)).toEqual({ code: 'EXPORT_EMPTY', params: {} });
    expect(await rows(author)).toEqual([]);
    expect(await jobs(author)).toEqual([]);
  });

  it('can be asked for again after it failed', async () => {
    const { author, secret } = await opened();
    const { id } = await ask(secret);
    await setRow(author, id!, { status: 'failed' });
    expect(await zip(secret, id!)).toMatchObject({ status: 'failed' });
    await notReady(secret, id!);
    const made = await ask(secret);
    expect(made).toMatchObject({ status: 'queued' });
    expect(made.id).not.toBe(id);
  });

  it("is in nobody's downloads", async () => {
    const { author, albumId, secret } = await opened();
    await ask(secret);
    expect((await author.get('/exports').expect(200)).body).toEqual({ items: [] });
    for (let i = 0; i < 3; i++) {
      await author.post('/exports', { albumId, format: 'original' }).expect(201);
    }
  });
});
