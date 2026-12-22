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
import { createFamily, createMember } from '../identity/testing.js';

describe('archive export tables', () => {
  const db: Database = createDatabase(databaseUrl());
  const familyDb = new FamilyDb(db);
  let a: FamilyContext;
  let b: FamilyContext;

  async function person(): Promise<FamilyContext> {
    const { familyId } = await createFamily(db);
    return { familyId, userId: (await createMember(db, familyId, 'member')).id };
  }

  beforeAll(async () => {
    a = await person();
    b = await person();
  });
  afterAll(() => db.destroy());

  async function newExport(ctx: FamilyContext, kind: string, status = 'queued'): Promise<string> {
    return familyDb.run(ctx, async (trx) => {
      const row = await trx
        .insertInto('export')
        .values({
          familyId: ctx.familyId,
          userId: ctx.userId,
          kind,
          name: 'x',
          format: 'original',
          assetIds: [],
          total: 1,
          bytes: 1,
          status,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return row.id;
    });
  }

  const addPart = (ctx: FamilyContext, exportId: string, number = 1) =>
    familyDb.run(ctx, (trx) =>
      trx
        .insertInto('exportPart')
        .values({
          familyId: ctx.familyId,
          exportId,
          number,
          assetIds: [],
          entryNames: [],
          bytes: 1,
        })
        .execute(),
    );

  const parts = (ctx: FamilyContext, exportId: string) =>
    familyDb.run(ctx, (trx) =>
      trx.selectFrom('exportPart').select('id').where('exportId', '=', exportId).execute(),
    );

  it('a part is invisible outside its family', async () => {
    const id = await newExport(a, 'mine', 'ready');
    await addPart(a, id);
    expect(await parts(a, id)).toHaveLength(1);
    expect(await parts(b, id)).toHaveLength(0);
  });

  it('a second archive export in progress violates export_one_archive_idx', async () => {
    const ctx = await person();
    await newExport(ctx, 'mine', 'building');
    await expect(newExport(ctx, 'family')).rejects.toMatchObject({
      constraint: 'export_one_archive_idx',
    });
  });

  it('a finished archive export does not block a new one', async () => {
    const ctx = await person();
    await newExport(ctx, 'mine', 'ready');
    await expect(newExport(ctx, 'mine')).resolves.toBeTypeOf('string');
  });

  it('a selection export beside an archive export is allowed', async () => {
    const ctx = await person();
    await newExport(ctx, 'departed');
    await expect(newExport(ctx, 'selection')).resolves.toBeTypeOf('string');
  });

  it('deleting an export deletes its parts', async () => {
    const id = await newExport(a, 'mine', 'ready');
    await addPart(a, id);
    await addPart(a, id, 2);
    await familyDb.run(a, (trx) => trx.deleteFrom('export').where('id', '=', id).execute());
    expect(await parts(a, id)).toHaveLength(0);
  });
});
