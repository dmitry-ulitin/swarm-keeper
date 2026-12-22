import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { NO_MIGRATIONS } from 'kysely/migration';
import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from './create-database.js';
import { databaseOwnerUrl } from './database-url.js';
import { createMigrator } from './migrator.js';

// Runs against swarm_keeper_test, migrated to latest by test/global-setup.ts.
describe('migrations', () => {
  // Migrations are DDL: the schema owner runs them, as `pnpm db:migrate` does.
  const db = createDatabase(databaseOwnerUrl());
  const migrator = createMigrator(db);

  afterAll(() => db.destroy());

  async function schemaState() {
    const extensions = await sql<{ extname: string }>`
      select extname from pg_extension where extname = 'pg_trgm'`.execute(db);
    const tables = await sql<{ name: string }>`
      select table_name as name from information_schema.tables
      where table_schema = 'public' and table_name not like 'kysely_%'
      order by table_name`.execute(db);
    return { trgm: extensions.rows.length === 1, tables: tables.rows.map((r) => r.name) };
  }

  it('runs against the test database', async () => {
    const { rows } = await sql<{ name: string }>`select current_database() as name`.execute(db);
    expect(rows[0]?.name).toBe('swarm_keeper_test');
  });

  it('enables pg_trgm and creates the Better Auth tables at latest', async () => {
    const state = await schemaState();
    expect(state.trgm).toBe(true);
    expect(state.tables).toEqual(
      expect.arrayContaining(['user', 'session', 'organization', 'member']),
    );
  });

  it('undoes archive exports as an owner that row security holds back', async () => {
    const { down } = (await import(
      new URL('../../migrations/1797964740554_archive_export.ts', import.meta.url).href
    )) as { down: (db: unknown) => Promise<void> };
    const familyId = randomUUID();
    const userId = randomUUID();
    const undo = new Error('undo');
    // All of it, the role included, is rolled back.
    const run = db.transaction().execute(async (trx) => {
      await sql`insert into organization (id, name, slug, created_at)
        values (${familyId}, 'x', ${familyId}, now())`.execute(trx);
      await sql`insert into "user" (id, name, email, email_verified, locale, ui_size)
        values (${userId}, 'x', ${`${userId}@example.test`}, true, 'en', 'compact')`.execute(trx);
      await sql`insert into export
        (family_id, user_id, kind, name, format, asset_ids, total, bytes, status)
        values (${familyId}, ${userId}, 'mine', 'x', 'original', '{}', 1, 1, 'ready'),
          (${familyId}, ${userId}, 'album', 'y', 'original', '{}', 1, 1, 'ready')`.execute(trx);
      await sql`create role plain_owner`.execute(trx);
      await sql`alter table export owner to plain_owner`.execute(trx);
      await sql`alter table export_part owner to plain_owner`.execute(trx);
      await sql`set local role plain_owner`.execute(trx);
      await down(trx);
      await sql`reset role`.execute(trx);
      const kinds = await sql<{ kind: string }>`
        select kind from export where family_id = ${familyId}`.execute(trx);
      expect(kinds.rows).toEqual([{ kind: 'album' }]);
      const forced = await sql<{ forced: boolean }>`
        select relforcerowsecurity as forced from pg_class where oid = 'export'::regclass`.execute(
        trx,
      );
      expect(forced.rows).toEqual([{ forced: true }]);
      throw undo;
    });
    await expect(run).rejects.toBe(undo);
  });

  // Every down undoes its up: all the way down leaves an empty schema, and back up restores it.
  it('rolls every migration back and forward again', async () => {
    const before = await schemaState();

    const down = await migrator.migrateTo(NO_MIGRATIONS);
    expect(down.error).toBeUndefined();
    expect(await schemaState()).toEqual({ trgm: false, tables: [] });

    const latest = await migrator.migrateToLatest();
    expect(latest.error).toBeUndefined();
    expect(await schemaState()).toEqual(before);
  });
});
