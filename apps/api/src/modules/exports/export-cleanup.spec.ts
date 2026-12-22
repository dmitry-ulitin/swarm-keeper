import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { ExportCleanup } from './export-cleanup.js';
import { exportRow, startExportsApp } from './testing.js';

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

const DAY = 86_400_000;

/** An export of one asset, then set by hand to `state`, with a stored ZIP when it has a key. */
async function exportIn(
  who: Person,
  state: {
    status: 'queued' | 'building' | 'ready' | 'failed' | 'cancelled';
    expiresAt?: Date;
    updatedAt?: Date;
    stored?: boolean;
  },
): Promise<{ id: string; key: string }> {
  const asset = await seed(who);
  const id = (await who.post('/exports', { assetIds: [asset.id], format: 'original' }).expect(201))
    .body.id as string;
  const key = `exports/${who.ctx.familyId}/${id}.zip`;
  if (state.stored) await storage.put(key, new Uint8Array([80, 75, 5, 6]), 'application/zip');
  await app.get(FamilyDb).run(who.ctx, (trx) =>
    trx
      .updateTable('export')
      .set({
        status: state.status,
        storageKey: state.stored ? key : null,
        expiresAt: state.expiresAt ?? null,
        ...(state.updatedAt && { updatedAt: state.updatedAt }),
      })
      .where('id', '=', id)
      .execute(),
  );
  return { id, key };
}

const memberId = async (who: Person) =>
  (
    await db
      .selectFrom('member')
      .select('id')
      .where('organizationId', '=', who.ctx.familyId)
      .where('userId', '=', who.ctx.userId)
      .executeTakeFirstOrThrow()
  ).id;

const parked = (who: Person, key: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx.selectFrom('orphanObject').select('id').where('storageKey', '=', key).execute(),
    );

describe('ExportCleanup', () => {
  it('deletes expired ZIPs and old failed or cancelled rows, keeps the rest', async () => {
    const me = await newFamily().person();
    const now = new Date();
    const expired = await exportIn(me, {
      status: 'ready',
      stored: true,
      expiresAt: new Date(now.getTime() - 1000),
    });
    const fresh = await exportIn(me, {
      status: 'ready',
      stored: true,
      expiresAt: new Date(now.getTime() + DAY),
    });
    const oldFailed = await exportIn(me, {
      status: 'failed',
      updatedAt: new Date(now.getTime() - 8 * DAY),
    });
    const newFailed = await exportIn(me, { status: 'cancelled', updatedAt: now });
    const building = await exportIn(me, { status: 'building', stored: true });

    await app.get(ExportCleanup).run(now);

    expect(await exportRow(app, me.ctx, expired.id)).toBeUndefined();
    expect(await storage.head(expired.key)).toBeNull();
    expect(await exportRow(app, me.ctx, oldFailed.id)).toBeUndefined();
    for (const kept of [fresh, newFailed, building]) {
      expect(await exportRow(app, me.ctx, kept.id)).toBeDefined();
    }
    expect(await storage.head(fresh.key)).not.toBeNull();
    expect(await storage.head(building.key)).not.toBeNull();
  });

  it('fails exports stuck waiting or building for 2 days, and parks their objects', async () => {
    const me = await newFamily().person();
    const now = new Date();
    const stuck = await exportIn(me, {
      status: 'building',
      stored: true,
      updatedAt: new Date(now.getTime() - 2 * DAY - 1000),
    });
    const waiting = await exportIn(me, {
      status: 'queued',
      updatedAt: new Date(now.getTime() - 2 * DAY - 1000),
    });
    const live = await exportIn(me, {
      status: 'building',
      updatedAt: new Date(now.getTime() - DAY),
    });

    await app.get(ExportCleanup).run(now);

    for (const gone of [stuck, waiting]) {
      expect(await exportRow(app, me.ctx, gone.id)).toMatchObject({
        status: 'failed',
        error: 'PROCESSING_FAILED',
        storageKey: null,
      });
    }
    expect(await storage.head(stuck.key)).toBeNull();
    expect((await exportRow(app, me.ctx, live.id))?.status).toBe('building');
  });

  it('a member removed from the family loses their exports and their ZIPs are parked', async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    const member = await f.person();
    const ready = await exportIn(member, {
      status: 'ready',
      stored: true,
      expiresAt: new Date(Date.now() + DAY),
    });
    const queued = await exportIn(member, { status: 'queued' });
    const ownerExport = await exportIn(owner, { status: 'queued' });

    await owner.del(`/family/members/${await memberId(member)}`).expect(200);

    expect(await exportRow(app, owner.ctx, ready.id)).toBeUndefined();
    expect(await exportRow(app, owner.ctx, queued.id)).toBeUndefined();
    expect(await exportRow(app, owner.ctx, ownerExport.id)).toBeDefined();
    expect(await parked(owner, ready.key)).toHaveLength(1);

    await app.get(ExportCleanup).run();
    expect(await storage.head(ready.key)).toBeNull();
  });

  it('a member who leaves loses theirs too', async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    const member = await f.person();
    const ready = await exportIn(member, {
      status: 'ready',
      stored: true,
      expiresAt: new Date(Date.now() + DAY),
    });
    await member.post('/family/leave').expect(200);
    expect(await exportRow(app, owner.ctx, ready.id)).toBeUndefined();
    expect(await parked(owner, ready.key)).toHaveLength(1);
  });

  /** An archive export in `status` with one part already stored. */
  async function archiveIn(
    who: Person,
    state: { status: string; expiresAt?: Date; updatedAt?: Date },
  ): Promise<{ id: string; key: string }> {
    await seed(who);
    const id = (await who.post('/exports/mine').expect(201)).body.id as string;
    const key = `exports/${who.ctx.familyId}/${id}-1-x.zip`;
    await storage.put(key, new Uint8Array([80, 75, 5, 6]), 'application/zip');
    await app.get(FamilyDb).run(who.ctx, async (trx) => {
      await trx
        .updateTable('exportPart')
        .set({ status: 'ready', storageKey: key, size: 4 })
        .where('exportId', '=', id)
        .execute();
      await trx.updateTable('export').set(state).where('id', '=', id).execute();
    });
    return { id, key };
  }

  it('the parts of an expired, stuck or deleted archive export go with it', async () => {
    const now = new Date();
    const past = new Date(now.getTime() - 3 * DAY);
    const me = await newFamily().person();
    const expired = await archiveIn(me, { status: 'ready', expiresAt: past });
    const stuck = await archiveIn(me, { status: 'building', updatedAt: past });
    await app.get(ExportCleanup).run(now);
    const deleted = await archiveIn(me, { status: 'ready' });
    await me.del(`/exports/${deleted.id}`).expect(204);
    await app.get(ExportCleanup).run(now);

    expect(await exportRow(app, me.ctx, expired.id)).toBeUndefined();
    expect(await exportRow(app, me.ctx, stuck.id)).toMatchObject({ status: 'failed' });
    expect(await exportRow(app, me.ctx, deleted.id)).toBeUndefined();
    for (const { key } of [expired, stuck, deleted]) expect(await storage.head(key)).toBeNull();
  });

  it('a member who leaves loses the parts of an archive export too', async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    const member = await f.person();
    const { id, key } = await archiveIn(member, { status: 'building' });
    await member.post('/family/leave').expect(200);
    expect(await exportRow(app, owner.ctx, id)).toBeUndefined();
    expect(await parked(owner, key)).toHaveLength(1);
  });
});
