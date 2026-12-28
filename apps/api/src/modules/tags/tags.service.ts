import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import { describeRights, mayDescribe, visibleAssets } from '../assets/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { createTags, renameTag } from './links.js';
import { MAX_TAGS } from './tag-input.js';

/** A tag in one spelling, and the photos it came on, or off. */
export interface TagLinks {
  name: string;
  ids: string[];
}

export interface TagChangeResult {
  added: TagLinks[];
  removed: TagLinks[];
}

/** The spelling most used among the rows; never one from a file the caller does not see. */
const spelling = sql<string>`mode() within group (order by asset_tag.name)`;

@Injectable()
export class TagsService {
  constructor(private readonly familyDb: FamilyDb) {}

  async list(
    ctx: FamilyContext,
  ): Promise<{ tags: { name: string; photos: number; documents: number }[] }> {
    const tags = await this.familyDb.run(ctx, (trx) =>
      visibleAssets(trx, ctx)
        .innerJoin('assetTag', 'assetTag.assetId', 'asset.id')
        .groupBy('assetTag.tagId')
        .select([
          spelling.as('name'),
          sql<number>`(count(*) filter (where asset.kind <> 'document'))::int`.as('photos'),
          sql<number>`(count(*) filter (where asset.kind = 'document'))::int`.as('documents'),
        ])
        .orderBy(sql`count(*)`, 'desc')
        .orderBy(sql`lower(${spelling})`)
        .execute(),
    );
    return { tags };
  }

  /** The tags on those of `ids` the caller sees; the others are left out without a word. */
  async counts(
    ctx: FamilyContext,
    ids: string[],
  ): Promise<{ tags: { name: string; count: number }[] }> {
    const tags = await this.familyDb.run(ctx, (trx) =>
      visibleAssets(trx, ctx)
        .innerJoin('assetTag', 'assetTag.assetId', 'asset.id')
        .where('asset.id', 'in', ids)
        .where('asset.kind', 'in', ['photo', 'video'])
        .groupBy('assetTag.tagId')
        .select([spelling.as('name'), sql<number>`count(*)::int`.as('count')])
        .orderBy(sql`count(*)`, 'desc')
        .orderBy(sql`lower(${spelling})`)
        .execute(),
    );
    return { tags };
  }

  rename(ctx: FamilyContext, names: { from: string; to: string }) {
    return this.familyDb.run(ctx, (trx) =>
      renameTag(trx, ctx, ['photo', 'video', 'document'], names),
    );
  }

  /**
   * Adds and removes tags on photos and videos, all or nothing. It touches only the tags named, so
   * two members tagging one photo do not undo each other. The answer says which photo gained or
   * lost which tag: enough to put everything back.
   */
  async change(
    ctx: FamilyContext,
    ids: string[],
    add: string[],
    remove: string[],
  ): Promise<TagChangeResult> {
    return this.familyDb.run(ctx, async (trx) => {
      await this.lock(trx, ctx, ids);
      await createTags(trx, ctx, add);
      const adding = await this.tagsNamed(trx, add);
      const removing = (await this.tagsNamed(trx, remove)).filter(
        ({ id }) => !adding.some((tag) => tag.id === id),
      );
      const has = new Map(ids.map((id) => [id, new Map<string, string>()]));
      const links = await trx
        .selectFrom('assetTag')
        .where('assetId', 'in', ids)
        .select(['assetId', 'tagId', 'name'])
        .execute();
      for (const { assetId, tagId, name } of links) has.get(assetId)!.set(tagId, name);

      const added = new Map(adding.map(({ name }) => [name, [] as string[]]));
      const removed = new Map<string, string[]>();
      const fresh: { familyId: string; assetId: string; tagId: string; name: string }[] = [];
      const changed: string[] = [];
      for (const [assetId, tags] of has) {
        const before = tags.size;
        const lost = removing.flatMap(({ id }) => tags.get(id) ?? []);
        const gained = adding.filter(({ id }) => !tags.has(id));
        if (gained.length > 0 && before - lost.length + gained.length > MAX_TAGS) {
          throw new ConflictException({ code: 'TOO_MANY_TAGS', params: { id: assetId } });
        }
        for (const name of lost) removed.set(name, [...(removed.get(name) ?? []), assetId]);
        for (const { id: tagId, name } of gained) {
          added.get(name)!.push(assetId);
          fresh.push({ familyId: ctx.familyId, assetId, tagId, name });
        }
        if (lost.length + gained.length > 0) changed.push(assetId);
      }
      if (removed.size > 0) {
        await trx
          .deleteFrom('assetTag')
          .where('assetId', 'in', ids)
          .where(
            'tagId',
            'in',
            removing.map(({ id }) => id),
          )
          .execute();
      }
      if (fresh.length > 0) await trx.insertInto('assetTag').values(fresh).execute();
      if (changed.length > 0) await this.record(trx, ctx, changed);
      const list = (names: Map<string, string[]>) =>
        [...names].flatMap(([name, on]) => (on.length > 0 ? [{ name, ids: on }] : []));
      return { added: list(added), removed: list(removed) };
    });
  }

  /** Locks the photos for the rest of the transaction, in one order whatever the request's. */
  private async lock(trx: Transaction<DB>, ctx: FamilyContext, ids: string[]): Promise<void> {
    const rows = await visibleAssets(trx, ctx)
      .where('asset.familyId', '=', ctx.familyId)
      .where('asset.kind', 'in', ['photo', 'video'])
      .where('asset.id', 'in', ids)
      .select(['asset.id', 'asset.ownerId', 'asset.visibility'])
      .orderBy('asset.id')
      .forUpdate()
      .execute();
    const found = new Map(rows.map((row) => [row.id, row]));
    const missing = ids.find((id) => !found.has(id));
    if (missing) throw new NotFoundException({ code: 'NOT_FOUND', params: { id: missing } });
    const rights = await describeRights(trx, ctx);
    const refused = ids.find((id) => !mayDescribe(ctx, rights, found.get(id)!));
    if (refused) throw new ForbiddenException({ code: 'FORBIDDEN', params: { id: refused } });
  }

  /** The family's tags of these names, each once, in the first spelling asked for. */
  private async tagsNamed(
    trx: Transaction<DB>,
    names: string[],
  ): Promise<{ id: string; name: string }[]> {
    if (names.length === 0) return [];
    const { rows } = await sql<{ id: string; name: string }>`
      select t.id, (array_agg(u.n order by u.i))[1] as name
      from unnest(${names}::text[]) with ordinality as u(n, i)
      join tag t on lower(t.name) = lower(u.n)
      group by t.id order by min(u.i)`.execute(trx);
    return rows;
  }

  private async record(trx: Transaction<DB>, ctx: FamilyContext, ids: string[]): Promise<void> {
    await trx.updateTable('asset').set({ updatedAt: new Date() }).where('id', 'in', ids).execute();
    for (const id of ids) {
      await recordAuditEvent(trx, {
        familyId: ctx.familyId,
        actorId: ctx.userId,
        action: 'asset.update',
        targetType: 'asset',
        targetId: id,
        params: { fields: ['tags'] },
      });
    }
  }
}
