import { Logger } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import {
  type DB,
  type Database,
  type FamilyContext,
  FamilyDb,
  SYSTEM_ACTOR,
} from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';

/** Error code of an invitation for a card that is not there, or is a member's. */
export const PERSON_NOT_FREE = 'PERSON_NOT_FREE';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The longest shown name is 200: this leaves room for a number. */
const NAME_MAX = 190;
const MAX_NAMESAKES = 1000;

/** The card belongs to nobody who is in the family now. For queries over `person`. */
const isFree = sql<boolean>`not exists (select 1 from member holder
  where holder.user_id = person.user_id and holder.organization_id = person.family_id)`;

/**
 * The member's card in the family, by its id: the one they have, else the one their invitation
 * was made for, else a new one with their account's name. Never one found by name: namesakes
 * would be mixed up. Null if they are not a member, or if it failed: that is logged, keeps
 * nobody out, and the next `GET /me` tries again. Call it once the membership is committed; for a
 * new account, whose only family it is, the family may be null.
 */
export async function ensureCard(
  db: Database,
  family: string | null,
  userId: string,
): Promise<string | null> {
  try {
    const familyId = family ?? (await onlyFamily(db, userId));
    if (!familyId) return null;
    const ctx: FamilyContext = { familyId, userId };
    return await new FamilyDb(db).run(ctx, async (trx) => {
      const card = await cardOf(trx, ctx);
      if (card) return card;
      // One request at a time makes it: the others wait here and find it.
      const member = await trx
        .selectFrom('member')
        .select('id')
        .where('organizationId', '=', familyId)
        .where('userId', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (!member) return null;
      return (
        (await cardOf(trx, ctx)) ?? (await takeInvited(trx, ctx)) ?? (await makeCard(trx, ctx))
      );
    });
  } catch (error) {
    new Logger('Members').error(`Giving user ${userId} a card failed: ${String(error)}`);
    return null;
  }
}

async function onlyFamily(db: Database, userId: string): Promise<string | undefined> {
  const member = await db
    .selectFrom('member')
    .select('organizationId')
    .where('userId', '=', userId)
    .executeTakeFirst();
  return member?.organizationId;
}

/** Whether an invitation may be made for the card: it is this family's, and no member has it. */
export async function isFreeCard(db: Database, familyId: string, id: unknown): Promise<boolean> {
  if (typeof id !== 'string' || !UUID.test(id)) return false;
  const ctx = { familyId, userId: SYSTEM_ACTOR };
  const card = await new FamilyDb(db).run(ctx, (trx) =>
    trx.selectFrom('person').select('id').where('id', '=', id).where(isFree).executeTakeFirst(),
  );
  return card !== undefined;
}

async function cardOf(trx: Transaction<DB>, ctx: FamilyContext): Promise<string | null> {
  const card = await trx
    .selectFrom('person')
    .select('id')
    .where('userId', '=', ctx.userId)
    .executeTakeFirst();
  return card?.id ?? null;
}

/** The card their last accepted invitation names, if it is still there and free. */
async function takeInvited(trx: Transaction<DB>, ctx: FamilyContext): Promise<string | null> {
  const invitation = await trx
    .selectFrom('invitation')
    .innerJoin('user', (join) =>
      join.on(sql<boolean>`lower("user".email) = lower(invitation.email)`),
    )
    .select('invitation.personId')
    .where('user.id', '=', ctx.userId)
    .where('invitation.organizationId', '=', ctx.familyId)
    .where('invitation.status', '=', 'accepted')
    .orderBy('invitation.createdAt', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!invitation?.personId) return null;
  const card = await trx
    .updateTable('person')
    .set({ userId: ctx.userId, updatedAt: sql`clock_timestamp()` })
    .where('id', '=', invitation.personId)
    .where(isFree)
    .returning('id')
    .executeTakeFirst();
  if (!card) return null;
  await audit(trx, ctx, card.id, 'person.account', { from: null, to: ctx.userId });
  return card.id;
}

async function makeCard(trx: Transaction<DB>, ctx: FamilyContext): Promise<string> {
  const user = await trx
    .selectFrom('user')
    .select(['name', 'email'])
    .where('id', '=', ctx.userId)
    .executeTakeFirstOrThrow();
  const name = (user.name.trim() || user.email.split('@')[0]!).slice(0, NAME_MAX);
  for (let number = 1; number <= MAX_NAMESAKES; number++) {
    const card = await trx
      .insertInto('person')
      .values({
        familyId: ctx.familyId,
        name: number === 1 ? name : `${name} (${number})`,
        userId: ctx.userId,
        createdBy: ctx.userId,
      })
      .onConflict((oc) => oc.doNothing())
      .returning('id')
      .executeTakeFirst();
    if (card) {
      await audit(trx, ctx, card.id, 'person.create');
      return card.id;
    }
  }
  throw new Error('No free name for the card');
}

function audit(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  id: string,
  action: string,
  params: Record<string, unknown> = {},
) {
  return recordAuditEvent(trx, {
    familyId: ctx.familyId,
    actorId: ctx.userId,
    action,
    targetType: 'person',
    targetId: id,
    params,
  });
}
