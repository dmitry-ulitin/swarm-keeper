import { setTimeout } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { JobsService } from '../jobs/index.js';
import { type Person, peopleKit } from './people.testing.js';
import { showPicture } from './show-picture.js';
import { startArchiveApp, withCopy } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, inFamily } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const timelineIds = async (who: Person) =>
  ((await who.get('/timeline').expect(200)).body.items as { id: string }[]).map((i) => i.id);

const asset = (who: Person, id: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('asset')
        .leftJoin('documentMeta', 'documentMeta.assetId', 'asset.id')
        .select(['asset.kind', 'asset.visibility', 'asset.updatedAt', 'documentMeta.title'])
        .where('asset.id', '=', id)
        .executeTakeFirstOrThrow(),
    );

const audits = (who: Person, id: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['actorId', 'params'])
        .where('targetId', '=', id)
        .where('action', '=', 'asset.kind')
        .orderBy('at')
        .execute(),
    );

describe('POST /assets/kind', () => {
  it('the owner makes photos documents and back, keeping their description', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const a = await seed(member, { name: 'Passport.jpg', visibility: 'private' });
    const b = await seed(member, { name: 'Letter.png' });
    const before = (await asset(member, a.id)).updatedAt;

    const made = await member
      .post('/assets/kind', { ids: [a.id, b.id], kind: 'document' })
      .expect(200);
    expect([...made.body.changed].sort()).toEqual([a.id, b.id].sort());
    expect(await timelineIds(member)).toEqual([]);
    const doc = await asset(member, a.id);
    expect(doc).toMatchObject({ kind: 'document', visibility: 'private', title: 'Passport' });
    expect(doc.updatedAt.getTime()).toBeGreaterThan(before.getTime());
    expect(await audits(member, a.id)).toEqual([
      { actorId: member.ctx.userId, params: { from: 'photo', to: 'document' } },
    ]);

    // Renamed while a document: the title survives a round trip through photos.
    await app
      .get(FamilyDb)
      .run(member.ctx, (trx) =>
        trx
          .updateTable('documentMeta')
          .set({ title: 'My passport' })
          .where('assetId', '=', a.id)
          .execute(),
      );
    await member.post('/assets/kind', { ids: [a.id], kind: 'photo' }).expect(200);
    expect(await timelineIds(member)).toEqual([a.id]);
    expect(await asset(member, a.id)).toMatchObject({ kind: 'photo', visibility: 'private' });
    await member.post('/assets/kind', { ids: [a.id], kind: 'document' }).expect(200);
    expect((await asset(member, a.id)).title).toBe('My passport');
  });

  it('leaves out what is already of that kind', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const doc = await seed(member, { kind: 'document' });
    const res = await member.post('/assets/kind', { ids: [doc.id], kind: 'document' }).expect(200);
    expect(res.body).toEqual({ changed: [] });
    expect(await audits(member, doc.id)).toEqual([]);
  });

  it('changes nothing when one of the assets is someone else’s', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const other = await fam.person();
    const mine = await seed(member);
    const theirs = await seed(other, { visibility: 'family' });
    const res = await member
      .post('/assets/kind', { ids: [mine.id, theirs.id], kind: 'document' })
      .expect(403);
    expect(res.body).toEqual({ code: 'FORBIDDEN', params: { id: theirs.id } });
    expect((await asset(member, mine.id)).kind).toBe('photo');
  });

  it('answers NOT_FOUND for what the caller cannot see', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const other = await fam.person();
    const hidden = await seed(other, { visibility: 'private' });
    const res = await member
      .post('/assets/kind', { ids: [hidden.id], kind: 'document' })
      .expect(404);
    expect(res.body).toEqual({ code: 'NOT_FOUND', params: { id: hidden.id } });
  });

  it('refuses a video as a document and a PDF as a photo', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const video = await seed(member, { kind: 'video' });
    const pdf = await seed(member, { kind: 'document', mime: 'application/pdf' });
    expect(
      (await member.post('/assets/kind', { ids: [video.id], kind: 'document' }).expect(409)).body,
    ).toEqual({ code: 'KIND_NOT_CONVERTIBLE', params: { id: video.id } });
    expect(
      (await member.post('/assets/kind', { ids: [pdf.id], kind: 'photo' }).expect(409)).body,
    ).toEqual({ code: 'KIND_NOT_CONVERTIBLE', params: { id: pdf.id } });
  });

  it('takes a photo whose turned picture is being put in place at that moment', async () => {
    const who = await newFamily().person();
    const { id } = await seed(who);
    await withCopy(app, who.ctx, id, 90);
    let res!: Promise<{ status: number; body: unknown }>;
    await inFamily(who, async (trx) => {
      await showPicture(trx, app.get(JobsService), who.ctx.familyId, id, null);
      res = who.post('/assets/kind', { ids: [id], kind: 'document' }).then((r) => r);
      // The request waits for the asset by now.
      await setTimeout(300);
    });
    const { status, body } = await res;
    expect([status, body]).toMatchObject([200, { changed: [id] }]);
  });

  it('refuses a viewer and bad input', async () => {
    const fam = newFamily();
    const viewer = await fam.person('viewer');
    const member = await fam.person();
    const a = await seed(member);
    await viewer.post('/assets/kind', { ids: [a.id], kind: 'document' }).expect(403);
    expect(
      (await member.post('/assets/kind', { ids: [a.id], kind: 'video' }).expect(400)).body,
    ).toEqual({ code: 'INVALID_REQUEST', params: { field: 'kind' } });
    await member.post('/assets/kind', { ids: [], kind: 'photo' }).expect(400);
  });
});
