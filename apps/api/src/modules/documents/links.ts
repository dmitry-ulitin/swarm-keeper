import { NotFoundException } from '@nestjs/common';
import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';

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
