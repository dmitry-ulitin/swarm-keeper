import { Logger } from '@nestjs/common';
import { CamelCasePlugin, Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DB } from './schema.js';

const logger = new Logger('Database');

/**
 * `timestamp` (without a zone) is a wall-clock time, such as a capture time as shot, and `date`
 * is a calendar day, such as a birthday: pg would read either as a Date in this process's zone,
 * so both stay the string Postgres sends.
 */
const TIMESTAMP_OID = 1114;
const DATE_OID = 1082;
const types = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
    oid === TIMESTAMP_OID || oid === DATE_OID
      ? (value: string) => value
      : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
};

/**
 * Kysely over a `pg` pool. Columns are snake_case in the database and camelCase in code.
 * The pool connects lazily, on the first query.
 */
export function createDatabase(url: string, options: { max?: number } = {}): Kysely<DB> {
  const pool = new pg.Pool({ connectionString: url, types, ...options });
  // An idle client that Postgres drops (restart, failover, idle timeout) emits 'error' on the pool.
  // Without a listener Node crashes the process; the pool discards the client and reconnects.
  pool.on('error', (error) => logger.warn(`Idle database connection lost: ${error.message}`));
  return new Kysely<DB>({
    dialect: new PostgresDialect({ pool }),
    plugins: [new CamelCasePlugin()],
  });
}
