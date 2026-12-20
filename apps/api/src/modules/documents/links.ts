import { NotFoundException } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';

/**
 * Makes `names` the asset's tags, each link keeping the spelling given. Tags are found or created
 * by `lower(name)` (Postgres's, never JS's): the unique index makes a concurrent creation wait
 * and then find the other's row, and creating them in one order keeps two such waits from
 * deadlocking.
 */
export async function setTags(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  assetId: string,
  names: string[],
): Promise<void> {
  if (names.length > 0) {
    await sql`insert into tag (family_id, name)
      select ${ctx.familyId}::uuid, n from unnest(${names}::text[]) as n order by lower(n)
      on conflict (family_id, lower(name)) do nothing`.execute(trx);
  }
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
 * Gives `assetIds` the tag `toTagId` spelt `to` in place of `fromTagId`; a document that had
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

/** Makes `personIds` the asset's people; an id not in the family is PERSON_NOT_FOUND. */
export async function setPeople(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  assetId: string,
  personIds: string[],
): Promise<void> {
  if (personIds.length > 0) {
    const found = new Set(
      (await trx.selectFrom('person').select('id').where('id', 'in', personIds).execute()).map(
        (p) => p.id,
      ),
    );
    const missing = personIds.find((id) => !found.has(id));
    if (missing) {
      throw new NotFoundException({ code: 'PERSON_NOT_FOUND', params: { id: missing } });
    }
  }
  let drop = trx.deleteFrom('assetPerson').where('assetId', '=', assetId);
  if (personIds.length > 0) drop = drop.where('personId', 'not in', personIds);
  await drop.execute();
  if (personIds.length > 0) {
    await trx
      .insertInto('assetPerson')
      .values(personIds.map((personId) => ({ familyId: ctx.familyId, assetId, personId })))
      .onConflict((oc) => oc.columns(['assetId', 'personId']).doNothing())
      .execute();
  }
}
