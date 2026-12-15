import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from './create-database.js';
import { databaseUrl } from './database-url.js';

describe('createDatabase', () => {
  const db = createDatabase(databaseUrl());
  const admin = createDatabase(databaseUrl());

  afterAll(async () => {
    await db.destroy();
    await admin.destroy();
  });

  it('survives Postgres dropping an idle pooled connection', async () => {
    const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(db);
    const pid = rows[0]?.pid;

    // The connection is now idle in the pool; kill it from the server side.
    await sql`select pg_terminate_backend(${pid})`.execute(admin);
    await new Promise((resolve) => setTimeout(resolve, 200));

    const next = await sql<{ one: number }>`select 1 as one`.execute(db);
    expect(next.rows).toEqual([{ one: 1 }]);
  });

  it('returns a timestamp without a zone as written, never shifted by the server zone', async () => {
    const { rows } = await sql<{ t: unknown; z: unknown }>`
      select '2023-07-14 18:05:09.25'::timestamp as t, now() as z`.execute(db);
    expect(rows[0]?.t).toBe('2023-07-14 18:05:09.25');
    expect(rows[0]?.z).toBeInstanceOf(Date);
  });
});
