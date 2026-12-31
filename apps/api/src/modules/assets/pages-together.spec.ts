import { readFile } from 'node:fs/promises';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import {
  countPrivateFiles,
  restoreMemberFiles,
  trashPrivateFiles,
  // eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
} from '../identity/member-files.js';
import { JobsService } from '../jobs/index.js';
import { type Person, peopleKit } from './people.testing.js';
import {
  type InitAnswer,
  fixture,
  putParts,
  sha256,
  startArchiveApp,
  uploadAs,
  withCopy,
} from './testing.js';
import { PurgeExpired } from './trash/purge-expired.js';
import { purgeAssets } from './trash/purge.service.js';
import { VerifyUpload } from './verify-upload.js';
import { hideOwnTrashedIn } from './visibility.service.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, joined, inFamily } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const TWO = [{ name: 'front.jpg' }, { name: 'back.jpg' }];
const DAY = 24 * 60 * 60 * 1000;

/** The document and its pages, the document first. */
const all = (who: Person, doc: { id: string; pages: { id: string }[] }) =>
  inFamily(who, async (trx) => {
    const ids = [doc.id, ...doc.pages.map((p) => p.id)];
    const rows = await trx.selectFrom('asset').selectAll().where('id', 'in', ids).execute();
    return ids.flatMap((id) => rows.filter((row) => row.id === id));
  });
const audits = (who: Person, action: string) =>
  inFamily(who, async (trx) =>
    (
      await trx
        .selectFrom('auditEvent')
        .select('targetId')
        .where('familyId', '=', who.ctx.familyId)
        .where('action', '=', action)
        .execute()
    ).map((e) => e.targetId),
  );
const tombstones = (who: Person) =>
  inFamily(who, async (trx) =>
    (await trx.selectFrom('tombstone').select('entityId').execute()).map((t) => t.entityId),
  );
const trash = async (who: Person) =>
  ((await who.get('/trash').expect(200)).body.items as { id: string }[]).map((i) => i.id);

describe('a document and its pages', () => {
  it('goes to the trash and comes back whole', async () => {
    const family = newFamily();
    const [who, admin] = [await family.person(), await family.person('admin')];
    const doc = await joined(who, TWO);
    const { id } = doc;
    expect((await admin.post('/assets/delete', { ids: [id] }).expect(200)).body).toEqual({
      deleted: [id],
    });
    const gone = await all(who, doc);
    expect(gone.map((a) => a.deletedBy)).toEqual(Array(3).fill(admin.ctx.userId));
    expect(new Set(gone.map((a) => a.deletedAt!.getTime())).size).toBe(1);
    expect(await trash(who)).toEqual([id]);
    expect(await audits(who, 'asset.delete')).toEqual([id]);
    await who.get(`/assets/${doc.pages[0]!.id}/thumb?size=256`).expect(404);

    const { body } = await who.post('/assets/restore', { ids: [id] }).expect(200);
    expect(body).toEqual({ restored: [id], alreadyLive: [] });
    expect((await all(who, doc)).map((a) => [a.deletedAt, a.deletedBy])).toEqual(
      Array(3).fill([null, null]),
    );
    expect(await audits(who, 'asset.restore')).toEqual([id]);
  });

  it('comes back whole though a page is live elsewhere', async () => {
    const who = await newFamily().person();
    const doc = await joined(who, TWO, { deleted: true });
    // The first page's file is the document's too, until it has a PDF.
    const twins = [];
    for (const { blobId } of doc.pages) twins.push(await seed(who, { blobId }));
    const { body } = await who.post('/assets/restore', { ids: [doc.id] }).expect(200);
    expect(body).toEqual({ restored: [doc.id], alreadyLive: [] });
    expect((await all(who, doc)).map((a) => a.deletedAt)).toEqual([null, null, null]);
  });

  it('does not keep a photo in the trash because of a page', async () => {
    const who = await newFamily().person();
    const doc = await joined(who, TWO);
    const photo = await seed(who, { blobId: doc.pages[0]!.blobId, deleted: true });
    const { body } = await who.post('/assets/restore', { ids: [photo.id] }).expect(200);
    expect(body).toEqual({ restored: [photo.id], alreadyLive: [] });
  });

  it('is purged whole', async () => {
    const who = await newFamily().person('admin');
    const doc = await joined(who, TWO, { deleted: true });
    const [front, back] = [doc.pages[0]!, doc.pages[1]!];
    const twin = await seed(who, { blobId: back.blobId });
    expect((await who.post('/trash/purge', { ids: [doc.id] }).expect(200)).body).toEqual({
      purged: [doc.id],
    });
    expect(await all(who, doc)).toEqual([]);
    expect((await tombstones(who)).sort()).toEqual([doc.id, ...doc.pages.map((p) => p.id)].sort());
    expect(await audits(who, 'asset.purge')).toEqual([doc.id]);
    const left = await inFamily(who, (trx) => trx.selectFrom('blob').select('id').execute());
    expect(left.map((b) => b.id)).toEqual([back.blobId]);
    expect(front.blobId).not.toBe(back.blobId);
    expect(await inFamily(who, (trx) => trx.selectFrom('asset').select('id').execute())).toEqual([
      { id: twin.id },
    ]);
  });

  it('is purged by the nightly job and by emptying the trash, which both end', async () => {
    const who = await newFamily().person('admin');
    const now = new Date();
    const many = Array.from({ length: 100 }, () => ({}));
    const count = () =>
      inFamily(who, (trx) =>
        trx
          .selectFrom('asset')
          .select(({ fn }) => fn.countAll<number>().as('n'))
          .executeTakeFirstOrThrow(),
      );
    const fill = async (deleted: Date) => {
      for (let n = 0; n < 6; n++) await joined(who, many, { deleted });
      expect(Number((await count()).n)).toBe(606);
    };
    await fill(new Date(now.getTime() - 31 * DAY));
    await app.get(PurgeExpired).run(now);
    expect(Number((await count()).n)).toBe(0);
    await fill(now);
    expect((await who.post('/trash/empty').expect(200)).body).toEqual({ purged: 6 });
    expect(Number((await count()).n)).toBe(0);
  }, 30_000);

  it('never loses a page alone', async () => {
    const who = await newFamily().person();
    const doc = await joined(who, TWO, { deleted: true });
    await inFamily(who, (trx) =>
      purgeAssets(trx, who.ctx.familyId, null, [doc.pages[0]!.id], app.get(JobsService)),
    );
    expect(await all(who, doc)).toHaveLength(3);
    expect(await tombstones(who)).toEqual([]);
  });

  it('is shown and hidden whole', async () => {
    const who = await newFamily().person();
    const live = await joined(who, TWO);
    const set = async (visibility: string) =>
      (await who.post('/assets/visibility', { ids: [live.id], visibility }).expect(200)).body;
    const seen = async (doc: typeof live) =>
      (await all(who, doc)).map((a) => [
        a.visibility,
        (a.pageBefore as { visibility: string } | null)?.visibility ?? null,
      ]);
    const as = (to: string) => [
      [to, null],
      [to, to],
      [to, to],
    ];
    expect(await set('private')).toEqual({ changed: [live.id] });
    expect(await seen(live)).toEqual(as('private'));
    expect(await set('family')).toEqual({ changed: [live.id] });
    expect(await seen(live)).toEqual(as('family'));
    expect(await audits(who, 'asset.visibility')).toEqual([live.id, live.id]);

    const trashed = await joined(who, TWO, { deleted: true });
    await inFamily(who, (trx) => hideOwnTrashedIn(trx, who.ctx, app.get(JobsService)));
    expect(await seen(trashed)).toEqual(as('private'));
    expect(await seen(live)).toEqual(as('family'));
    expect(await audits(who, 'asset.visibility')).toEqual([live.id, live.id, trashed.id]);
  });

  it('leaves and returns with its owner', async () => {
    const who = await newFamily().person();
    const { familyId, userId } = who.ctx;
    const hidden = await joined(who, TWO, { visibility: 'private' });
    const shown = await joined(who, TWO);
    expect(await inFamily(who, (trx) => countPrivateFiles(trx, familyId, userId))).toBe(1);
    const now = new Date();
    expect(
      await inFamily(who, (trx) => trashPrivateFiles(trx, familyId, userId, userId, now)),
    ).toBe(1);
    const gone = await all(who, hidden);
    expect(gone.map((a) => [a.trashedWithMember, a.deletedBy])).toEqual(
      Array(3).fill([true, userId]),
    );
    expect((await all(who, shown)).map((a) => a.deletedAt)).toEqual([null, null, null]);
    expect(await audits(who, 'asset.delete')).toEqual([hidden.id]);

    // Its first page's file came again meanwhile.
    await seed(who, { blobId: hidden.pages[0]!.blobId, visibility: 'private' });
    expect(await inFamily(who, (trx) => restoreMemberFiles(trx, familyId, userId))).toEqual([
      hidden.id,
    ]);
    const back = await all(who, hidden);
    expect(back.map((a) => [a.trashedWithMember, a.deletedBy, a.deletedAt])).toEqual(
      Array(3).fill([false, null, null]),
    );
    expect(await audits(who, 'asset.restore')).toEqual([hidden.id]);
  });
});

describe('uploading a file that is a page', () => {
  const NAME = 'exif-orient6.jpg';
  const init = (who: Person, bytes: { size: number; sha256: string }, kind?: string) =>
    who.post('/uploads', { ...bytes, mime: 'image/jpeg', originalName: 'x.jpg', kind });

  it('names the document when it starts', async () => {
    const family = newFamily();
    const [who, other] = [await family.person(), await family.person()];
    const page = await uploadAs(app, who, NAME, 'image/jpeg');
    const doc = await joined(who, [{}, page]);
    const uploaded = { size: page.bytes.length, sha256: sha256(page.bytes) };
    const copy = await withCopy(app, who.ctx, page.id);
    const exists = { status: 'exists', assetId: doc.id, kind: 'document' };
    for (const file of [uploaded, { size: 20, sha256: copy.sha256 }]) {
      for (const kind of [undefined, 'document']) {
        expect((await init(who, file, kind).expect(200)).body).toEqual(exists);
        expect((await init(other, file, kind).expect(201)).body.status).toBe('upload');
      }
    }
  });

  it('ends with the document when it became one meanwhile', async () => {
    const who = await newFamily().person();
    const bytes = await readFile(fixture(NAME));
    const answer = (await init(who, { size: bytes.length, sha256: sha256(bytes) }).expect(201))
      .body as InitAnswer;
    const page = await uploadAs(app, who, NAME, 'image/jpeg');
    const doc = await joined(who, [{}, page]);
    const uploadId = answer.uploadId!;
    const parts = await putParts(bytes, answer);
    await who.post(`/uploads/${uploadId}/complete`, { parts }).expect(202);
    await app.get(VerifyUpload).run({ ...who.ctx, uploadId });
    const upload = await inFamily(who, (trx) =>
      trx
        .selectFrom('upload')
        .select(['status', 'assetId'])
        .where('id', '=', uploadId)
        .executeTakeFirst(),
    );
    expect(upload).toEqual({ status: 'done', assetId: doc.id });
  });

  it('leaves a document in the trash as it is', async () => {
    const who = await newFamily().person();
    const page = await uploadAs(app, who, NAME, 'image/jpeg');
    const doc = await joined(who, [page, {}], { deleted: true });
    const again = await uploadAs(app, who, NAME, 'image/jpeg');
    expect([doc.id, page.id]).not.toContain(again.id);
    expect((await all(who, doc)).map((a) => a.deletedAt !== null)).toEqual([true, true, true]);
    const { rows } = await inFamily(who, (trx) =>
      sql<{ id: string }>`select id from asset where deleted_at is null and page_of is null
        and blob_id = ${page.blobId}`.execute(trx),
    );
    expect(rows).toEqual([{ id: again.id }]);
  });
});
