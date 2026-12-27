import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type JobWithMetadata, PgBoss, fromKysely } from 'pg-boss';
import type { DB } from '../../database/index.js';
import { JOBS_OPTIONS, type JobsOptions } from './jobs-options.js';

export const JOBS_DATABASE_URL = Symbol('JOBS_DATABASE_URL');
const SCHEMA = 'pgboss';

/**
 * The pg-boss queue inside PostgreSQL. Its schema comes from a migration; this service never
 * runs DDL (`migrate: false`), since it connects as the application role.
 */
/**
 * Which attempt of a job this is: the last one has `retryCount === retryLimit`. `signal` aborts
 * when pg-boss gives up on the attempt (it expired): a long handler stops at its next check.
 */
export interface JobAttempt {
  retryCount: number;
  retryLimit: number;
  signal?: AbortSignal;
}

@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Jobs');
  private readonly boss: PgBoss;
  private readonly queues = new Set<string>();

  constructor(
    @Inject(JOBS_OPTIONS) private readonly options: JobsOptions,
    @Inject(JOBS_DATABASE_URL) connectionString: string,
  ) {
    this.boss = new PgBoss({
      connectionString,
      schema: SCHEMA,
      migrate: false,
      createSchema: false,
      supervise: options.worker,
      schedule: options.worker,
      max: 4,
    });
    this.boss.on('error', (error) => this.logger.error(error.stack ?? error.message));
  }

  get isWorker(): boolean {
    return this.options.worker;
  }

  async onModuleInit(): Promise<void> {
    await this.boss.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.boss.stop({ graceful: true });
  }

  /** Enqueues a job in `trx`: it is committed or rolled back with the caller's changes. */
  async send(
    trx: Transaction<DB>,
    name: string,
    data: object,
    options: {
      retryLimit?: number;
      /** Seconds before the first retry; with `retryBackoff` each next one waits longer. */
      retryDelay?: number;
      retryBackoff?: boolean;
      expireInSeconds?: number;
      /** Seconds before the job may start. */
      startAfter?: number;
      /** A queue starts its jobs from the highest (default 0) down, then in the order sent. */
      priority?: number;
    } = {},
  ): Promise<void> {
    await this.ensureQueue(name);
    await this.boss.send(name, data, { ...options, db: fromKysely(trx) });
  }

  /**
   * The jobs of a queue nobody began yet, put off ones too, whose data has all of `data`; with
   * `minPriority`, only from there up. A job is seen once its transaction is through, and
   * everything else that transaction wrote with it.
   */
  async waiting<T extends object>(
    trx: Transaction<DB>,
    name: string,
    data: Partial<T>,
    minPriority?: number,
  ): Promise<{ id: string; data: T }[]> {
    const { rows } = await sql<{ id: string; data: T }>`select id, data from pgboss.job
      where name = ${name} and state < 'active' and not blocked
        and data @> ${JSON.stringify(data)}::jsonb
        ${minPriority === undefined ? sql`` : sql`and priority >= ${minPriority}`}`.execute(trx);
    return rows;
  }

  /** Takes jobs that wait out of a queue: what they ask for is done. One begun meanwhile goes on. */
  async drop(trx: Transaction<DB>, name: string, jobs: readonly { id: string }[]): Promise<void> {
    if (jobs.length === 0) return;
    const ids = jobs.map((job) => job.id);
    await sql`delete from pgboss.job where name = ${name} and id = any(${ids}::uuid[])
      and state < 'active'`.execute(trx);
  }

  /**
   * Worker only: handles each job's data; a throw fails the attempt and pg-boss retries.
   * `concurrency` bounds this queue's jobs in flight per worker process (default 4). The
   * handler learns which attempt it is: on the last one it may settle a failure for good.
   */
  async work<T>(
    name: string,
    handler: (data: T, attempt: JobAttempt) => Promise<void>,
    options: { concurrency?: number } = {},
  ): Promise<void> {
    this.assertWorker('work');
    await this.ensureQueue(name);
    // One job per fetch keeps failures per job; several in parallel and a short poll drain a
    // backlog (a large import, a worker restart) instead of taking one job every 2 s.
    await this.boss.work(
      name,
      {
        pollingIntervalSeconds: 0.5,
        localConcurrency: options.concurrency ?? 4,
        includeMetadata: true,
      },
      async (jobs: JobWithMetadata<T>[]) => {
        for (const job of jobs) {
          await handler(job.data, {
            retryCount: job.retryCount,
            retryLimit: job.retryLimit,
            signal: job.signal,
          });
        }
      },
    );
  }

  /** Worker only: sends a job now, outside any transaction (a run at start-up, say). */
  async sendNow(name: string, data: object = {}): Promise<void> {
    this.assertWorker('sendNow');
    await this.ensureQueue(name);
    await this.boss.send(name, data);
  }

  /** Worker only: sends a job on a cron schedule (UTC). */
  async schedule(name: string, cron: string): Promise<void> {
    this.assertWorker('schedule');
    await this.ensureQueue(name);
    await this.boss.schedule(name, cron);
  }

  /** Queues are rows (create_queue inserts; no DDL without partitioning); idempotent. */
  private async ensureQueue(name: string): Promise<void> {
    if (!this.queues.has(name)) {
      await this.boss.createQueue(name);
      this.queues.add(name);
    }
  }

  private assertWorker(what: string): void {
    if (!this.options.worker) {
      throw new Error(`Jobs: ${what} runs only in the worker process`);
    }
  }
}
