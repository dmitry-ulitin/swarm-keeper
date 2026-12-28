import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { type AssetKind, describeRights, visibleAssets } from '../assets/index.js';
import { recordAuditEvent } from '../audit/index.js';

/**
 * The family's tags for `names`, made when there are none. Tags are found or created by
 * `lower(name)` (Postgres's, never JS's): the unique index makes a concurrent creation wait and
 * then find the other's row, and creating them in one order keeps two such waits from deadlocking.
 */
export async function createTags(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  names: string[],
): Promise<void> {
  if (names.length === 0) return;
  await sql`insert into tag (family_id, name)
    select ${ctx.familyId}::uuid, n from unnest(${names}::text[]) as n order by lower(n)
    on conflict (family_id, lower(name)) do nothing`.execute(trx);
}

/**
 * Makes `names` the asset's tags, each link keeping the spelling given.
 */
export async function setTags(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  assetId: string,
  names: string[],
): Promise<void> {
  await createTags(trx, ctx, names);
  await sql`delete from asset_tag at where at.asset_id = ${assetId}
    and not exists (select 1 from unnest(${names}::text[]) as n where lower(n) = lower(at.name))`.execute(
    trx,
  );
  if (names.length > 0) {
    await sql`insert into asset_tag (family_id, asset_id, tag_id, name)
      select ${ctx.familyId}::uuid, ${assetId}::uuid, t.id, u.n
      from (
        -- One spelling per lower(): JS and Postgres lowercase a few letters ('İ') differently.
        select distinct on (lower(n)) n from unnest(${names}::text[]) with ordinality as u(n, i)
        order by lower(n), i
      ) u join tag t on lower(t.name) = lower(u.n)
      order by lower(u.n)
      on conflict (asset_id, tag_id) do update set name = excluded.name, updated_at = now()
        where asset_tag.name is distinct from excluded.name`.execute(trx);
  }
}

/**
 * Gives `assetIds` the tag `toTagId` spelt `to` in place of `fromTagId`; an asset that had
 * both keeps one link. The same id renames the spelling only.
 */
export async function moveTag(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  assetIds: string[],
  fromTagId: string,
  toTagId: string,
  to: string,
): Promise<void> {
  await sql`insert into asset_tag (family_id, asset_id, tag_id, name)
    select ${ctx.familyId}::uuid, a, ${toTagId}::uuid, ${to}
    from unnest(${assetIds}::uuid[]) as a order by a
    on conflict (asset_id, tag_id) do update set name = excluded.name, updated_at = now()
      where asset_tag.name is distinct from excluded.name`.execute(trx);
  if (toTagId !== fromTagId) {
    await trx
      .deleteFrom('assetTag')
      .where('tagId', '=', fromTagId)
      .where('assetId', 'in', assetIds)
      .execute();
  }
}

/**
 * Renames a tag on the live assets of these `kinds` the caller sees; a name another tag has (any
 * case) merges into it. Other members' private assets keep theirs: unseen, so never touched, and
 * a tag only they carry is TAG_NOT_FOUND. For whoever describes the family's files.
 */
export async function renameTag(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  kinds: readonly AssetKind[],
  names: { from: string; to: string },
): Promise<{ name: string; photos: number; documents: number }> {
  if (!(await describeRights(trx, ctx)).create) {
    throw new ForbiddenException({ code: 'FORBIDDEN', params: {} });
  }
  const tagNotFound = () => new NotFoundException({ code: 'TAG_NOT_FOUND', params: {} });
  const byName = (name: string) =>
    trx
      .selectFrom('tag')
      .select('id')
      .where(sql<boolean>`lower(name) = lower(${name})`)
      .executeTakeFirst();
  const source = await byName(names.from);
  if (!source) throw tagNotFound();
  const found = await visibleAssets(trx, ctx)
    .innerJoin('assetTag', 'assetTag.assetId', 'asset.id')
    .where('assetTag.tagId', '=', source.id)
    .where('asset.kind', 'in', kinds)
    .select(['asset.id', 'asset.kind'])
    .orderBy('asset.id')
    // The links too: a link an edit took off while we waited drops out, as the edit saw it.
    .forUpdate(['asset', 'assetTag'])
    .execute();
  if (found.length === 0) throw tagNotFound();
  const ids = found.map((row) => row.id);
  await createTags(trx, ctx, [names.to]);
  const target = await byName(names.to);
  if (!target) throw tagNotFound();
  await moveTag(trx, ctx, ids, source.id, target.id, names.to);
  await trx.updateTable('asset').set({ updatedAt: new Date() }).where('id', 'in', ids).execute();
  await recordAuditEvent(trx, {
    familyId: ctx.familyId,
    actorId: ctx.userId,
    action: 'tag.rename',
    targetType: 'tag',
    targetId: source.id,
    params: { from: names.from, to: names.to, count: ids.length },
  });
  const documents = found.filter((row) => row.kind === 'document').length;
  return { name: names.to, photos: ids.length - documents, documents };
}
