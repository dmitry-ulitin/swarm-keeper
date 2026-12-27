import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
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
import { JobsService } from './jobs.service.js';

// Real pg-boss against the test database, connected as the application role (no DDL rights).
describe('JobsService', () => {
  const db: Database = createDatabase(databaseUrl());
  const familyDb = new FamilyDb(db);
  const worker = new JobsService({ worker: true }, databaseUrl());
  const api = new JobsService({ worker: false }, databaseUrl());
  let ctx: FamilyContext;

  beforeAll(async () => {
    const f = await createFamily(db);
    ctx = { familyId: f.familyId, userId: f.ownerId };
    await worker.onModuleInit();
    await api.onModuleInit();
  });
  afterAll(async () => {
    await api.onModuleDestroy();
    await worker.onModuleDestroy();
    await db.destroy();
  });

  const queued = async (name: string) =>
    Number(
      (
        await sql<{ n: string }>`select count(*) as n from pgboss.job where name = ${name}`.execute(
          db,
        )
      ).rows[0]?.n,
    );

  it('enqueues nothing when the surrounding transaction rolls back', async () => {
    const name = `test.rollback-${randomUUID()}`;
    await expect(
      familyDb.run(ctx, async (trx) => {
        await api.send(trx, name, { n: 1 });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await queued(name)).toBe(0);
  });

  it('delivers a job sent in a committed transaction to a worker handler', async () => {
    const name = `test.commit-${randomUUID()}`;
    const received = new Promise<unknown>((resolve) => {
      void worker.work<{ n: number }>(name, async (data) => resolve(data));
    });
    await familyDb.run(ctx, (trx) => api.send(trx, name, { n: 2 }));
    await expect(received).resolves.toEqual({ n: 2 });
  });

  it('runs one job at a time with concurrency 1', async () => {
    const name = `test.serial-${randomUUID()}`;
    let running = 0;
    let overlapped = false;
    let done = 0;
    const finished = new Promise<void>((resolve) => {
      void worker.work(
        name,
        async () => {
          running++;
          if (running > 1) overlapped = true;
          await new Promise((r) => setTimeout(r, 300));
          running--;
          if (++done === 3) resolve();
        },
        { concurrency: 1 },
      );
    });
    await familyDb.run(ctx, async (trx) => {
      for (const n of [1, 2, 3]) await api.send(trx, name, { n });
    });
    await finished;
    expect(overlapped).toBe(false);
  }, 20_000);

  it('tells the handler which attempt it is, with the signal that aborts on expiry', async () => {
    const name = `test.attempt-${randomUUID()}`;
    const seen = new Promise<unknown>((resolve) => {
      void worker.work(name, async (_data, attempt) => resolve(attempt));
    });
    await familyDb.run(ctx, (trx) => api.send(trx, name, { n: 1 }, { retryLimit: 3 }));
    await expect(seen).resolves.toEqual({
      retryCount: 0,
      retryLimit: 3,
      signal: expect.any(AbortSignal),
    });
  });

  it('finds the jobs that wait by their data, and takes out those not begun', async () => {
    const name = `test.waiting-${randomUUID()}`;
    await familyDb.run(ctx, async (trx) => {
      await api.send(trx, name, { of: 'a', n: 1 });
      await api.send(trx, name, { of: 'a', n: 2 }, { startAfter: 60 });
      await api.send(trx, name, { of: 'b', n: 3 }, { priority: 1 });
    });
    const waiting = (data: object, minPriority?: number) =>
      familyDb.run(ctx, (trx) => api.waiting<object>(trx, name, data, minPriority));
    const ids = await waiting({ of: 'a' });
    expect(ids).toHaveLength(2);
    expect((await waiting({ n: 2 })).map((job) => job.data)).toEqual([{ of: 'a', n: 2 }]);
    expect(await waiting({ of: 'c' })).toEqual([]);
    expect(await waiting({}, 1)).toEqual(await waiting({ of: 'b' }));

    // Whatever became of one in the meantime is not undone.
    await sql`update pgboss.job set state = 'active' where id = ${ids[0].id}`.execute(db);
    await familyDb.run(ctx, (trx) => api.drop(trx, name, ids));
    expect(await waiting({ of: 'a' })).toEqual([]);
    expect(await queued(name)).toBe(2);
  });

  it('starts those of a higher priority first, however long the others wait', async () => {
    const name = `test.priority-${randomUUID()}`;
    await familyDb.run(ctx, async (trx) => {
      for (const n of [1, 2]) await api.send(trx, name, { n });
    });
    await familyDb.run(ctx, (trx) => api.send(trx, name, { n: 3 }, { priority: 1 }));
    const order: number[] = [];
    await new Promise<void>((resolve) => {
      void worker.work<{ n: number }>(
        name,
        async ({ n }) => {
          if (order.push(n) === 3) resolve();
        },
        { concurrency: 1 },
      );
    });
    expect(order).toEqual([3, 1, 2]);
  });

  it('sends a job outside any transaction, from the worker only', async () => {
    const name = `test.now-${randomUUID()}`;
    const received = new Promise<unknown>((resolve) => {
      void worker.work<object>(name, async (data) => resolve(data));
    });
    await worker.sendNow(name);
    await expect(received).resolves.toEqual({});
    await expect(api.sendNow(name)).rejects.toThrow(/worker/);
  });

  it('works and schedules only in the worker process', async () => {
    expect(api.isWorker).toBe(false);
    await expect(api.work('test.nope', async () => {})).rejects.toThrow(/worker/);
    await expect(api.schedule('test.nope', '0 3 * * *')).rejects.toThrow(/worker/);
  });
});
