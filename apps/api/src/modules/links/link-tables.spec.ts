import type { INestApplication } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type DB,
  type Database,
  type FamilyContext,
  FamilyDb,
  createDatabase,
  databaseUrl,
} from '../../database/index.js';
// Test helpers of another module: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { findLink } from './find-link.js';
import { isSecret, newSecret } from './secret.js';
import { type Person, linkKit, startLinksApp } from './testing.js';

describe('album link tables', () => {
  let app: INestApplication;
  let auth: Auth;
  let authDb: Database;
  // The application role, as the API connects: row security applies to it.
  const db: Database = createDatabase(databaseUrl());
  const familyDb = new FamilyDb(db);
  const kit = linkKit(() => ({ app, db: authDb, auth }));

  beforeAll(async () => {
    ({ app, db: authDb, auth } = await startLinksApp());
  });
  afterAll(async () => {
    await app?.close();
    await db.destroy();
  });

  /** A family of one with an album open by a link. */
  async function opened() {
    const who = await kit.newFamily().person();
    const albumId = (await kit.album(who)).id;
    const secret = await kit.openLink(who, albumId);
    const row = await familyDb.run(who.ctx, (trx) =>
      trx
        .selectFrom('albumLink')
        .select('id')
        .where('albumId', '=', albumId)
        .executeTakeFirstOrThrow(),
    );
    return { who, albumId, secret, id: row.id };
  }

  /** A transaction that has only app.link_secret set, as the lookup's. */
  const bySecret = <T>(secret: string, fn: (trx: Transaction<DB>) => Promise<T>) =>
    db.transaction().execute(async (trx) => {
      await sql`select set_config('app.link_secret', ${secret}, true)`.execute(trx);
      return fn(trx);
    });

  it('makes secrets of 32 characters that differ', () => {
    const secrets = Array.from({ length: 100 }, newSecret);
    expect(secrets.every(isSecret)).toBe(true);
    expect(new Set(secrets).size).toBe(100);
  });

  it('ends no secret in a sign that a chat may leave out of the link', () => {
    const secrets = Array.from({ length: 5000 }, newSecret);
    expect(secrets.filter((secret) => !isSecret(secret)).length).toBe(0);
    expect(secrets.filter((secret) => /[^A-Za-z0-9]$/.test(secret)).length).toBe(0);
    // Elsewhere both signs stay.
    expect(secrets.some((secret) => secret.includes('-'))).toBe(true);
    expect(secrets.some((secret) => secret.includes('_'))).toBe(true);
  });

  it('finds a link by its secret without a family', async () => {
    const { who, albumId, secret, id } = await opened();
    expect(await findLink(db, secret)).toEqual({ id, familyId: who.ctx.familyId, albumId });
    expect(await findLink(db, newSecret())).toBeNull();
  });

  it('shows no links without the exact secret', async () => {
    const { secret, id } = await opened();
    await opened();
    const ids = (trx: Database | Transaction<DB>) =>
      trx.selectFrom('albumLink').select('id').execute();
    expect(await ids(db)).toEqual([]);
    expect(await bySecret('', ids)).toEqual([]);
    expect(await bySecret(newSecret(), ids)).toEqual([]);
    expect(await bySecret(secret.slice(0, -1), ids)).toEqual([]);
    expect(await bySecret(secret, ids)).toEqual([{ id }]);
    // The setting ends with its transaction: a pooled connection shows nothing afterwards.
    expect(await ids(db)).toEqual([]);
  });

  it('gives the lookup nothing to change', async () => {
    const { who, albumId, secret, id } = await opened();
    const [updated, deleted] = await bySecret(secret, async (trx) => [
      await trx.updateTable('albumLink').set({ secret: newSecret() }).executeTakeFirst(),
      await trx.deleteFrom('albumLink').executeTakeFirst(),
    ]);
    expect(updated).toMatchObject({ numUpdatedRows: 0n });
    expect(deleted).toMatchObject({ numDeletedRows: 0n });
    await expect(
      bySecret(secret, (trx) =>
        trx
          .insertInto('albumLink')
          .values({ familyId: who.ctx.familyId, albumId, secret: newSecret() })
          .execute(),
      ),
    ).rejects.toThrow(/row-level security/);
    expect(await findLink(db, secret)).toMatchObject({ id });
  });

  it('takes no malformed secret to the database', async () => {
    // Nothing listens there: a query would reject.
    const nowhere = createDatabase('postgres://nobody:nothing@127.0.0.1:1/none');
    const secret = newSecret();
    for (const damaged of [
      '',
      secret.slice(1),
      `${secret}a`,
      `${secret}.`,
      'a.'.repeat(16),
      `${secret}?fbclid=1`,
    ]) {
      expect(await findLink(nowhere, damaged), damaged).toBeNull();
    }
    await expect(findLink(nowhere, secret)).rejects.toThrow();
    await nowhere.destroy();
  });

  const addZip = (ctx: FamilyContext, linkId: string, status: string) =>
    familyDb.run(ctx, async (trx) => {
      const row = await trx
        .insertInto('albumLinkZip')
        .values({
          familyId: ctx.familyId,
          linkId,
          files: [],
          status,
          total: 1,
          bytes: 1,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return row.id;
    });

  const zips = (who: Person) =>
    familyDb.run(who.ctx, (trx) => trx.selectFrom('albumLinkZip').select('id').execute());

  it('allows one ZIP being made per link', async () => {
    const { who, id } = await opened();
    const first = await addZip(who.ctx, id, 'queued');
    const oneBeingMade = { constraint: 'album_link_zip_one_making_idx' };
    await expect(addZip(who.ctx, id, 'queued')).rejects.toMatchObject(oneBeingMade);
    await expect(addZip(who.ctx, id, 'building')).rejects.toMatchObject(oneBeingMade);
    await familyDb.run(who.ctx, (trx) =>
      trx.updateTable('albumLinkZip').set({ status: 'ready' }).where('id', '=', first).execute(),
    );
    await expect(addZip(who.ctx, id, 'queued')).resolves.toBeTypeOf('string');
    expect(await zips(who)).toHaveLength(2);
  });

  it('drops the link with its album, and the ZIPs with the link', async () => {
    const { who, albumId, secret, id } = await opened();
    await addZip(who.ctx, id, 'ready');
    await familyDb.run(who.ctx, (trx) =>
      trx.deleteFrom('album').where('id', '=', albumId).execute(),
    );
    expect(await findLink(db, secret)).toBeNull();
    expect(await zips(who)).toEqual([]);
  });
});
