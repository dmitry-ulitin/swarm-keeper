import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type FamilyRole, isFamilyRole } from '@swarm-keeper/permissions';
import type { Transaction } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { LAST_OWNER, checkManage } from './member-rules.js';
import { SINGLE_ROLE_REQUIRED } from './organization-hooks.js';

interface MemberRow {
  id: string;
  userId: string;
  role: FamilyRole;
}

/** A role from a request body: exactly one family role. */
export function parseRole(body: unknown): FamilyRole {
  const role = (body as { role?: unknown } | null)?.role;
  if (!isFamilyRole(role)) {
    throw new BadRequestException({ code: SINGLE_ROLE_REQUIRED, params: {} });
  }
  return role;
}

/**
 * Locks the family's owner rows, in id order, and returns how many there are. Every change that
 * could take away an owner takes this lock first, so two owners demoting each other at once
 * cannot leave the family with none.
 */
async function lockOwners(trx: Transaction<DB>, familyId: string): Promise<number> {
  const rows = await trx
    .selectFrom('member')
    .select('id')
    .where('organizationId', '=', familyId)
    .where('role', '=', 'owner')
    .orderBy('id')
    .forUpdate()
    .execute();
  return rows.length;
}

async function memberById(trx: Transaction<DB>, familyId: string, id: string): Promise<MemberRow> {
  const row = await trx
    .selectFrom('member')
    .select(['id', 'userId', 'role'])
    .where('organizationId', '=', familyId)
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row || !isFamilyRole(row.role)) {
    throw new NotFoundException({ code: 'NOT_FOUND', params: { id } });
  }
  return { ...row, role: row.role };
}

async function memberByUser(
  trx: Transaction<DB>,
  familyId: string,
  userId: string,
): Promise<MemberRow> {
  const row = await trx
    .selectFrom('member')
    .select(['id', 'userId', 'role'])
    .where('organizationId', '=', familyId)
    .where('userId', '=', userId)
    .forUpdate()
    .executeTakeFirst();
  // The route's guard found this membership a moment ago; gone now means it was just removed.
  if (!row || !isFamilyRole(row.role))
    throw new NotFoundException({ code: 'NOT_FOUND', params: {} });
  return { ...row, role: row.role };
}

const lastOwner = () => new ConflictException({ code: LAST_OWNER, params: {} });

/** Roles, removal and leaving (A6c): each one transaction with its audit event. */
@Injectable()
export class MembersService {
  constructor(private readonly familyDb: FamilyDb) {}

  async setRole(
    ctx: FamilyContext,
    memberId: string,
    role: FamilyRole,
  ): Promise<{ id: string; role: FamilyRole }> {
    return this.familyDb.run(ctx, async (trx) => {
      const owners = await lockOwners(trx, ctx.familyId);
      const target = await memberById(trx, ctx.familyId, memberId);
      // Checked first: after a concurrent demotion this is what the second owner ran into.
      if (target.role === 'owner' && role !== 'owner' && owners <= 1) throw lastOwner();
      const actor = await memberByUser(trx, ctx.familyId, ctx.userId);
      checkManage(actor, target, role);
      if (target.role === role) return { id: target.id, role };
      await trx.updateTable('member').set({ role }).where('id', '=', target.id).execute();
      await recordAuditEvent(trx, {
        familyId: ctx.familyId,
        actorId: ctx.userId,
        action: 'member.role',
        targetType: 'user',
        targetId: target.userId,
        params: { from: target.role, to: role },
      });
      return { id: target.id, role };
    });
  }
}
