import { Logger } from '@nestjs/common';
import { sql } from 'kysely';
import type { Database } from '../../database/index.js';

/**
 * Somebody has joined the family: if exactly one member was there before them, that member is
 * marked with the moment (A12), so that they are told once who can see the archive now. It goes by
 * the order of joining, not by a count, so two who join at once mark the same person.
 *
 * Call it once the membership is committed; for a new account, whose only family it is, the
 * family may be null. Never rejects: nobody is kept out for want of a mark.
 */
export async function noteJoin(
  db: Database,
  familyId: string | null,
  userId: string,
): Promise<void> {
  try {
    await sql`
      update member m
      set alone_until = least(m.alone_until, n.created_at)
      from member n
      where n.user_id = ${userId}::uuid
        and (${familyId}::uuid is null or n.organization_id = ${familyId}::uuid)
        and m.organization_id = n.organization_id
        and (m.created_at, m.id) < (n.created_at, n.id)
        and not exists (
          select 1 from member o
          where o.organization_id = n.organization_id and o.id not in (m.id, n.id)
            and (o.created_at, o.id) < (n.created_at, n.id)
        )`.execute(db);
  } catch (error) {
    new Logger('Members').error(
      `Noting that user ${userId} has joined a family failed: ${String(error)}`,
    );
  }
}

/** Names of those who joined since the caller was alone in the family, oldest first. */
export async function newcomersOf(
  db: Database,
  familyId: string,
  userId: string,
): Promise<string[]> {
  const rows = await db
    .selectFrom('member as me')
    .innerJoin('member as joined', 'joined.organizationId', 'me.organizationId')
    .innerJoin('user', 'user.id', 'joined.userId')
    .select('user.name')
    .where('me.organizationId', '=', familyId)
    .where('me.userId', '=', userId)
    .whereRef('joined.id', '!=', 'me.id')
    .whereRef('joined.createdAt', '>=', 'me.aloneUntil')
    .orderBy('joined.createdAt')
    .orderBy('joined.id')
    .execute();
  return rows.map((row) => row.name);
}

/** The caller has read who joined. */
export async function newcomersSeen(db: Database, familyId: string, userId: string): Promise<void> {
  await db
    .updateTable('member')
    .set({ aloneUntil: null })
    .where('organizationId', '=', familyId)
    .where('userId', '=', userId)
    .where('aloneUntil', 'is not', null)
    .execute();
}
