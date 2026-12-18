import { NotFoundException } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';

/**
 * Makes `names` the asset's tags. Tags are found or created by name, whatever the case: the
 * unique index on `lower(name)` makes a concurrent creation wait and then find the other's row.
 */
export async function setTags(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  assetId: string,
  names: string[],
): Promise<void> {
  let tagIds: string[] = [];
  if (names.length > 0) {
    await sql`insert into tag (family_id, name)
      select ${ctx.familyId}::uuid, n from unnest(${names}::text[]) as n
      on conflict (family_id, lower(name)) do nothing`.execute(trx);
    const lower = names.map((n) => n.toLowerCase());
    tagIds = (
      await trx
        .selectFrom('tag')
        .select('id')
        .where(sql<boolean>`lower(name) = any(${lower}::text[])`)
        .execute()
    ).map((t) => t.id);
  }
  let drop = trx.deleteFrom('assetTag').where('assetId', '=', assetId);
  if (tagIds.length > 0) drop = drop.where('tagId', 'not in', tagIds);
  await drop.execute();
  if (tagIds.length > 0) {
    await trx
      .insertInto('assetTag')
      .values(tagIds.map((tagId) => ({ familyId: ctx.familyId, assetId, tagId })))
      .onConflict((oc) => oc.columns(['assetId', 'tagId']).doNothing())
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
