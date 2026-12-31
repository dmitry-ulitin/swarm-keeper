import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { JobsService } from '../jobs/index.js';
import { RENDER_EDITS, type RenderEditsJob } from './jobs.js';
import { type Person, peopleKit } from './people.testing.js';
import { ProcessBlob } from './process-blob.js';
import { RenderEdits } from './render-edits.js';
import { showPicture } from './show-picture.js';
import { startArchiveApp, uploadAs, withCopy } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, inFamily } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const SIZE = { width: 800, height: 600 };
const photo = (who: Person, o: Parameters<typeof seed>[1] = {}) => seed(who, { ...SIZE, ...o });
const put = (who: Person, id: string, turn: unknown) => who.put(`/assets/${id}/edits`, { turn });
const jobsFor = async (id: string) =>
  (
    await sql<{ data: RenderEditsJob }>`select data from pgboss.job
      where name = ${RENDER_EDITS} and data->>'assetId' = ${id} order by created_on`.execute(db)
  ).rows.map((r) => r.data);
const audits = (who: Person, id: string) =>
  inFamily(who, (trx) =>
    trx
      .selectFrom('auditEvent')
      .select(['actorId', 'action', 'params'])
      .where('targetId', '=', id)
      .execute(),
  );
const NONE = { turn: 0, wanted: null, failed: false, pictureVersion: 0, ...SIZE };

describe('PUT /assets/:id/edits', () => {
  it('asks for a turned copy, and shows it once it is made', async () => {
    const who = await newFamily().person();
    const p = await uploadAs(app, who, 'exif-orient6.jpg', 'image/jpeg');
    await app.get(ProcessBlob).run({ familyId: who.ctx.familyId, blobId: p.blobId });
    const before = (await who.get(`/assets/${p.id}/edits`).expect(200)).body;
    expect(before).toMatchObject({ turn: 0, wanted: null, failed: false, pictureVersion: 0 });

    const asked = (await put(who, p.id, 90).expect(200)).body;
    expect(asked).toEqual({ ...before, wanted: 90 });
    const [job] = await jobsFor(p.id);
    await app.get(RenderEdits).run(job!);
    const after = {
      ...{ turn: 90, wanted: null, failed: false, pictureVersion: 1 },
      ...{ width: before.height, height: before.width },
    };
    expect((await who.get(`/assets/${p.id}/edits`).expect(200)).body).toEqual(after);
    const details = (await who.get(`/assets/${p.id}/details`).expect(200)).body;
    expect(details).toMatchObject({ edits: after, width: after.width, height: after.height });
  });

  it('gives the uploaded file back at once', async () => {
    const who = await newFamily().person();
    const p = await photo(who);
    await withCopy(app, who.ctx, p.id, 90);
    expect((await who.get(`/assets/${p.id}/edits`)).body).toMatchObject({ turn: 90, width: 600 });
    expect((await put(who, p.id, 0).expect(200)).body).toEqual({ ...NONE, pictureVersion: 2 });
    expect(await jobsFor(p.id)).toEqual([]);
  });

  it('drops a turn asked for before when the shown one is asked for', async () => {
    const who = await newFamily().person();
    const p = await photo(who);
    await put(who, p.id, 90).expect(200);
    expect((await put(who, p.id, 0).expect(200)).body).toEqual(NONE);
    const [job] = await jobsFor(p.id);
    await app.get(RenderEdits).run(job!);
    expect((await who.get(`/assets/${p.id}/edits`)).body).toEqual(NONE);
  });

  it('takes a turn that comes while another picture is being put in place', async () => {
    const who = await newFamily().person();
    const p = await photo(who);
    await withCopy(app, who.ctx, p.id, 90);
    let res!: Promise<{ status: number; body: unknown }>;
    await inFamily(who, async (trx) => {
      await showPicture(trx, app.get(JobsService), who.ctx.familyId, p.id, null);
      res = put(who, p.id, 180).then((r) => r);
      // The request waits for the asset by now.
      await setTimeout(300);
    });
    const { status, body } = await res;
    expect([status, body]).toEqual([200, { ...NONE, wanted: 180, pictureVersion: 2 }]);
  });

  it('does a repeated request once, and says who asked', async () => {
    const who = await newFamily().person();
    const p = await photo(who);
    await put(who, p.id, 270).expect(200);
    expect((await put(who, p.id, 270).expect(200)).body.wanted).toBe(270);
    expect(await jobsFor(p.id)).toHaveLength(1);
    expect(await audits(who, p.id)).toEqual([
      { actorId: who.ctx.userId, action: 'asset.update', params: { fields: ['turn'] } },
    ]);
  });

  it('tells that a copy could not be made, until another is asked for', async () => {
    const who = await newFamily().person();
    const p = await photo(who);
    await inFamily(who, (trx) =>
      trx.updateTable('asset').set({ editsError: 'EDIT_FAILED' }).where('id', '=', p.id).execute(),
    );
    expect((await who.get(`/assets/${p.id}/edits`)).body).toEqual({ ...NONE, failed: true });
    expect((await put(who, p.id, 90)).body).toEqual({ ...NONE, wanted: 90 });
  });

  it('takes only ready pictures', async () => {
    const who = await newFamily().person();
    const pdf = await seed(who, { kind: 'document', mime: 'application/pdf' });
    const video = await seed(who, { kind: 'video' });
    const failed = await photo(who, { failed: true });
    const processing = await photo(who);
    await inFamily(who, (trx) =>
      trx
        .updateTable('asset')
        .set({ status: 'processing' })
        .where('id', '=', processing.id)
        .execute(),
    );
    for (const { id } of [pdf, video, failed, processing]) {
      const res = await put(who, id, 90).expect(409);
      expect(res.body).toEqual({ code: 'EDIT_NOT_SUPPORTED', params: { id } });
    }
    const document = await photo(who, { kind: 'document' });
    await put(who, document.id, 90).expect(200);
  });

  it('takes a whole quarter turn', async () => {
    const who = await newFamily().person();
    const p = await photo(who);
    for (const turn of [45, 360, -90, '90', null, undefined]) {
      const res = await put(who, p.id, turn).expect(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'turn' } });
    }
  });

  it('is for whoever may describe the photo', async () => {
    const family = newFamily();
    const [owner, member, viewer] = [
      await family.person(),
      await family.person(),
      await family.person('viewer'),
    ];
    const shared = await photo(owner);
    await put(viewer, shared.id, 90).expect(403);
    await viewer.get(`/assets/${shared.id}/edits`).expect(200);
    await put(member, shared.id, 90).expect(200);
    const hidden = await photo(owner, { visibility: 'private' });
    const trashed = await photo(member, { deleted: true });
    const foreign = await photo(await newFamily().person());
    for (const id of [hidden.id, trashed.id, foreign.id, randomUUID(), 'x']) {
      await put(member, id, 90).expect(404);
      await member.get(`/assets/${id}/edits`).expect(404);
    }
  });

  it('tells nothing to somebody else who has the same file', async () => {
    const family = newFamily();
    const [one, other] = [await family.person(), await family.person()];
    const mine = await photo(one, { visibility: 'private' });
    const theirs = await photo(other, { visibility: 'private', blobId: mine.blobId });
    const seen = async () => [
      (await other.get(`/assets/${theirs.id}/edits`).expect(200)).text,
      (await other.get(`/assets/${theirs.id}/details`).expect(200)).text,
    ];
    const before = await seen();
    await put(one, mine.id, 90).expect(200);
    expect(await seen()).toEqual(before);
    await put(one, mine.id, 0).expect(200);
    await withCopy(app, one.ctx, mine.id);
    expect(await seen()).toEqual(before);
    // And theirs is turned from the uploaded file, whatever was done to the other.
    await put(other, theirs.id, 180).expect(200);
    expect((await one.get(`/assets/${mine.id}/edits`)).body).toMatchObject({
      turn: 90,
      wanted: null,
    });
  });
});

describe('GET /assets/:id/file', () => {
  const download = async (who: Person, id: string, route: 'file' | 'original') => {
    const res = await who.get(`/assets/${id}/${route}`).expect(302);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const got = await fetch(res.headers['location']!);
    return {
      type: got.headers.get('content-type'),
      name: /filename="([^"]*)"/.exec(got.headers.get('content-disposition')!)![1],
      bytes: Buffer.from(await got.arrayBuffer()),
    };
  };

  it('gives the picture as it is shown; /original the uploaded file', async () => {
    const who = await newFamily().person();
    const p = await uploadAs(app, who, 'photo.heic', 'image/heic');
    await app.get(ProcessBlob).run({ familyId: who.ctx.familyId, blobId: p.blobId });
    const original = await download(who, p.id, 'original');
    expect(original).toMatchObject({ type: 'image/heic', name: 'photo.heic', bytes: p.bytes });
    expect(await download(who, p.id, 'file')).toEqual(original);

    await put(who, p.id, 90).expect(200);
    await app.get(RenderEdits).run((await jobsFor(p.id))[0]!);
    const file = await download(who, p.id, 'file');
    expect(file).toMatchObject({ type: 'image/jpeg', name: 'photo.jpg' });
    expect(file.bytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(await download(who, p.id, 'original')).toEqual(original);
  });

  it('keeps the name of a file that stays what it was', async () => {
    const who = await newFamily().person();
    const p = await photo(who, { name: 'IMG_1.JPEG' });
    await withCopy(app, who.ctx, p.id);
    expect((await download(who, p.id, 'file')).name).toBe('IMG_1.JPEG');
  });

  it('is NOT_FOUND for what the caller cannot see', async () => {
    const family = newFamily();
    const [owner, other] = [await family.person(), await family.person()];
    const hidden = await photo(owner, { visibility: 'private' });
    for (const id of [hidden.id, randomUUID(), 'x']) {
      await other.get(`/assets/${id}/file`).expect(404);
    }
  });
});
