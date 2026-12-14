import { type Kysely, sql } from 'kysely';
import { getConstructionPlans } from 'pg-boss';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * The job queue's own schema. pg-boss would create and migrate it at start, but the application
 * role has no DDL rights, so the owner creates it here and the API and worker start pg-boss with
 * `migrate: false`. A pg-boss upgrade that changes its schema ships with a migration of ours
 * (getMigrationPlans). Not archive tables: no family_id, no RLS; grants are explicit, as for any
 * non-archive table.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql.raw(getConstructionPlans('pgboss')).execute(db);
  await sql`grant usage on schema pgboss to swarm_keeper_app`.execute(db);
  await sql`grant select, insert, update, delete on all tables in schema pgboss to swarm_keeper_app`.execute(
    db,
  );
  await sql`grant usage, select on all sequences in schema pgboss to swarm_keeper_app`.execute(db);
  await sql`grant execute on all functions in schema pgboss to swarm_keeper_app`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`drop schema if exists pgboss cascade`.execute(db);
}
