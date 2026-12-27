import { NotFoundException } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { isUuid, releasePerson } from '../assets/index.js';
import { recordAuditEvent } from '../audit/index.js';
import type { JobsService } from '../jobs/index.js';
import { MAX_NAME, invalid, text } from './card-input.js';

/** Somebody the family knows, or a name typed for them. */
export type PersonChoice = { personId: string } | { name: string };

/** A person as an answer about faces shows them. */
export interface NamedPerson {
  id: string;
  name: string;
}

export const personNotFound = (id: string) =>
  new NotFoundException({ code: 'PERSON_NOT_FOUND', params: { id } });

/** `{ personId }` or `{ name }` of a body, not both; the name trimmed, 1 to 200 characters. */
export function parsePersonChoice(body: unknown): PersonChoice {
  if (!body || typeof body !== 'object') throw invalid('body');
  const { personId, name } = body as { personId?: unknown; name?: unknown };
  if (personId === undefined) return { name: text(name, MAX_NAME, 'name') };
  if (typeof personId !== 'string' || !isUuid(personId)) throw invalid('personId');
  if (name !== undefined) throw invalid('name');
  return { personId };
}

/**
 * The person chosen, their card locked. A name somebody has, in any case (Postgres's `lower`), is
 * that person; one nobody has makes a card with that name alone, whoever the caller is: whether
 * they may say who somebody is was settled before.
 */
export async function nameToPerson(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  who: PersonChoice,
): Promise<NamedPerson & { created: boolean }> {
  const people = trx.selectFrom('person').select(['id', 'name']).forNoKeyUpdate();
  if ('personId' in who) {
    const person = await people.where('id', '=', who.personId).executeTakeFirst();
    if (!person) throw personNotFound(who.personId);
    return { ...person, created: false };
  }
  for (;;) {
    const known = await people
      .where(sql<string>`lower(name)`, '=', sql<string>`lower(${who.name})`)
      .executeTakeFirst();
    if (known) return { ...known, created: false };
    // Waits for another card of this name being made; when there is one now, it is found above.
    const { rows } = await sql<NamedPerson>`insert into person (family_id, name, created_by)
      values (${ctx.familyId}, ${who.name}, ${ctx.userId})
      on conflict (family_id, lower(name)) do nothing returning id, name`.execute(trx);
    if (rows.length > 0) {
      await auditPerson(trx, ctx, rows[0].id, 'person.create');
      return { ...rows[0], created: true };
    }
  }
}

/**
 * Takes back a card a naming made, when that is undone: unless anybody filled it in, gave it to an
 * account, linked it to a document or an invitation, or named another face with it since. The
 * faces of the naming itself are unnamed by now.
 */
export async function unmakePerson(
  trx: Transaction<DB>,
  jobs: JobsService,
  ctx: FamilyContext,
  id: string,
): Promise<void> {
  // Whoever is linking something to it is waited for; what they did is seen by the query below.
  await trx.selectFrom('person').select('id').where('id', '=', id).forUpdate().execute();
  const untouched = await trx
    .selectFrom('person')
    .select('id')
    .where('id', '=', id)
    // Every change of a card moves it.
    .whereRef('updatedAt', '=', 'createdAt')
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('face')
            .select('face.id')
            .whereRef('face.personId', '=', 'person.id')
            .where('face.state', '=', 'named'),
        ),
      ),
    )
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('assetPerson')
            .select('assetPerson.assetId')
            .whereRef('assetPerson.personId', '=', 'person.id'),
        ),
      ),
    )
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('invitation')
            .select('invitation.id')
            .whereRef('invitation.personId', '=', 'person.id'),
        ),
      ),
    )
    .executeTakeFirst();
  if (!untouched) return;
  // Those the archive took for them meanwhile.
  await releasePerson(trx, jobs, ctx.familyId, id);
  await deletePerson(trx, ctx, id);
}

/** Deletes a card with its contacts and links, leaving a tombstone and an audit event. */
export async function deletePerson(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  id: string,
): Promise<void> {
  await trx.deleteFrom('person').where('id', '=', id).execute();
  await trx
    .insertInto('tombstone')
    .values({ familyId: ctx.familyId, entityType: 'person', entityId: id })
    .execute();
  await auditPerson(trx, ctx, id, 'person.delete');
}

export const auditPerson = (
  trx: Transaction<DB>,
  ctx: FamilyContext,
  id: string,
  action: string,
  params?: Record<string, unknown>,
) =>
  recordAuditEvent(trx, {
    familyId: ctx.familyId,
    actorId: ctx.userId,
    action,
    targetType: 'person',
    targetId: id,
    ...(params && { params }),
  });
