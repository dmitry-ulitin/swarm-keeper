import { Injectable, NotFoundException } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { isUuid } from '../assets/index.js';

export interface PersonSummary {
  id: string;
  name: string;
  /** Live documents linked to the person that the caller sees. */
  documentCount: number;
}

const notFound = (id: string) =>
  new NotFoundException({ code: 'PERSON_NOT_FOUND', params: { id } });

/** People named on documents: not necessarily users (grandparents, children). */
@Injectable()
export class PeopleService {
  constructor(private readonly familyDb: FamilyDb) {}

  async list(ctx: FamilyContext): Promise<{ people: PersonSummary[] }> {
    const people = await this.familyDb.run(ctx, (trx) => this.summaries(trx, ctx).execute());
    return { people };
  }

  async create(ctx: FamilyContext, name: string): Promise<PersonSummary> {
    return this.familyDb.run(ctx, async (trx) => {
      const row = await trx
        .insertInto('person')
        .values({ familyId: ctx.familyId, name, createdBy: ctx.userId })
        .returning(['id', 'name'])
        .executeTakeFirstOrThrow();
      await this.audit(trx, ctx, row.id, 'person.create');
      return { ...row, documentCount: 0 };
    });
  }

  async rename(ctx: FamilyContext, id: string, name: string): Promise<PersonSummary> {
    return this.familyDb.run(ctx, async (trx) => {
      const person = await this.find(trx, id);
      if (person.name !== name) {
        await trx
          .updateTable('person')
          .set({ name, updatedAt: new Date() })
          .where('id', '=', id)
          .execute();
        await this.audit(trx, ctx, id, 'person.rename', { from: person.name, to: name });
      }
      return this.summaries(trx, ctx).where('person.id', '=', id).executeTakeFirstOrThrow();
    });
  }

  /** Removes the person and their links; the documents stay, their sync state is bumped. */
  async delete(ctx: FamilyContext, id: string): Promise<void> {
    await this.familyDb.run(ctx, async (trx) => {
      await this.find(trx, id);
      await trx
        .updateTable('asset')
        .set({ updatedAt: new Date() })
        .where('id', 'in', (eb) =>
          eb.selectFrom('assetPerson').select('assetId').where('personId', '=', id),
        )
        .execute();
      await trx.deleteFrom('person').where('id', '=', id).execute();
      await trx
        .insertInto('tombstone')
        .values({ familyId: ctx.familyId, entityType: 'person', entityId: id })
        .execute();
      await this.audit(trx, ctx, id, 'person.delete');
    });
  }

  private summaries(trx: Transaction<DB>, ctx: FamilyContext) {
    return trx
      .selectFrom('person')
      .select([
        'person.id',
        'person.name',
        sql<number>`(select count(*)::int from asset_person ap join asset a on a.id = ap.asset_id
          where ap.person_id = person.id and a.kind = 'document' and a.deleted_at is null
          and (a.owner_id = ${ctx.userId}::uuid or a.visibility = 'family'))`.as('documentCount'),
      ])
      .orderBy(sql`lower(person.name)`)
      .orderBy('person.id');
  }

  private async find(trx: Transaction<DB>, id: string) {
    if (!isUuid(id)) throw notFound(id);
    const row = await trx
      .selectFrom('person')
      .select(['id', 'name'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw notFound(id);
    return row;
  }

  private audit(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    id: string,
    action: string,
    params?: Record<string, unknown>,
  ) {
    return recordAuditEvent(trx, {
      familyId: ctx.familyId,
      actorId: ctx.userId,
      action,
      targetType: 'person',
      targetId: id,
      ...(params && { params }),
    });
  }
}
