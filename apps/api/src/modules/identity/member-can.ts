import { roles, isFamilyRole } from '@swarm-keeper/permissions';
import type { Kysely, Transaction } from 'kysely';
import type { DB } from '../../database/index.js';
import type { Resource } from './rules.js';

/**
 * Whether the user is a member of the family whose single role allows the action. For work
 * outside HTTP (jobs), where no guard ran: membership may have changed since the request that
 * queued it. No 2FA rule: jobs never perform admin actions.
 */
export async function memberCan(
  db: Kysely<DB> | Transaction<DB>,
  familyId: string,
  userId: string,
  resource: Resource,
  action: string,
): Promise<boolean> {
  const member = await db
    .selectFrom('member')
    .select('role')
    .where('organizationId', '=', familyId)
    .where('userId', '=', userId)
    .executeTakeFirst();
  if (!member || !isFamilyRole(member.role)) {
    return false;
  }
  return roles[member.role].authorize({ [resource]: [action] } as never).success;
}
