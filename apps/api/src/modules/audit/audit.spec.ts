import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Database,
  type FamilyContext,
  FamilyDb,
  createDatabase,
  databaseUrl,
} from '../../database/index.js';
// Test helpers of another module: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { createFamily } from '../identity/testing.js';
import { recordAuditEvent } from './audit.js';

describe('recordAuditEvent', () => {
  const db: Database = createDatabase(databaseUrl());
  const familyDb = new FamilyDb(db);
  let ctx: FamilyContext;
  const targetId = '01900000-0000-7000-8000-0000000000ff';

  beforeAll(async () => {
    const f = await createFamily(db);
    ctx = { familyId: f.familyId, userId: f.ownerId };
  });
  afterAll(() => db.destroy());

  const events = () =>
    familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['familyId', 'actorId', 'action', 'targetType', 'targetId', 'params'])
        .where('targetId', '=', targetId)
        .execute(),
    );

  it('writes one event in the caller transaction', async () => {
    await familyDb.run(ctx, (trx) =>
      recordAuditEvent(trx, {
        familyId: ctx.familyId,
        actorId: ctx.userId,
        action: 'asset.upload',
        targetType: 'asset',
        targetId,
        params: { size: 5 },
      }),
    );
    expect(await events()).toEqual([
      {
        familyId: ctx.familyId,
        actorId: ctx.userId,
        action: 'asset.upload',
        targetType: 'asset',
        targetId,
        params: { size: 5 },
      },
    ]);
  });

  it('rolls back with the transaction', async () => {
    const before = (await events()).length;
    await expect(
      familyDb.run(ctx, async (trx) => {
        await recordAuditEvent(trx, {
          familyId: ctx.familyId,
          actorId: ctx.userId,
          action: 'asset.upload',
          targetType: 'asset',
          targetId,
        });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect((await events()).length).toBe(before);
  });
});
