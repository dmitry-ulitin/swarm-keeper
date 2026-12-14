import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, createDatabase, databaseUrl } from '../../database/index.js';
import { memberCan } from './member-can.js';
import { addMember, createFamily, createMember } from './testing.js';

describe('memberCan', () => {
  const db: Database = createDatabase(databaseUrl());
  let familyId: string;

  beforeAll(async () => {
    ({ familyId } = await createFamily(db));
  });
  afterAll(() => db.destroy());

  it('lets a member upload', async () => {
    const user = await createMember(db, familyId, 'member');
    expect(await memberCan(db, familyId, user.id, 'asset', 'create')).toBe(true);
  });

  it('does not let a viewer upload', async () => {
    const user = await createMember(db, familyId, 'viewer');
    expect(await memberCan(db, familyId, user.id, 'asset', 'create')).toBe(false);
  });

  it('gives a removed member nothing', async () => {
    const user = await createMember(db, familyId, 'member');
    await db.deleteFrom('member').where('userId', '=', user.id).execute();
    expect(await memberCan(db, familyId, user.id, 'asset', 'create')).toBe(false);
  });

  it('gives a member of another family nothing here', async () => {
    const other = await createFamily(db);
    const user = await createMember(db, other.familyId, 'owner');
    expect(await memberCan(db, familyId, user.id, 'asset', 'create')).toBe(false);
  });

  it('refuses a list of roles', async () => {
    const user = await createMember(db, (await createFamily(db)).familyId, 'member');
    await addMember(db, familyId, user.id, 'admin,member');
    expect(await memberCan(db, familyId, user.id, 'asset', 'create')).toBe(false);
  });
});
