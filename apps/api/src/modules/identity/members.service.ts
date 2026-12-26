import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { type FamilyRole, isFamilyRole } from '@swarm-keeper/permissions';
import { type Transaction, sql } from 'kysely';
import {
  DATABASE,
  type DB,
  type Database,
  type FamilyContext,
  FamilyDb,
} from '../../database/index.js';
import { publicUrl } from './auth-env.js';
import { TRASH_DAYS } from './retention.js';
import { recordAuditEvent } from '../audit/index.js';
import {
  countPrivateFiles,
  dropFamilyExports,
  dropMemberExports,
  hidePrivateAlbums,
  trashPrivateFiles,
} from './member-files.js';
import { LAST_OWNER, checkManage } from './member-rules.js';
import { newcomersSeen } from './newcomers.js';
import { MAILER, type Mailer } from './mailer.js';
import { permissionsOf } from './rules.js';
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

const DAY_MS = 24 * 60 * 60 * 1000;

export interface FamilyMemberView {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: string;
  createdAt: string;
  /** `MM-DD`, or null. */
  birthday: string | null;
  /** Their card; null until they next open the app, if joining could not make it. */
  personId: string | null;
}

/** `{ name }`: a trimmed family name of 1–100 characters. */
export function parseFamilyName(body: unknown): string {
  const value = ((body ?? {}) as Record<string, unknown>)['name'];
  const name = typeof value === 'string' ? value.trim() : '';
  if (name.length === 0 || name.length > 100) {
    throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'name' } });
  }
  return name;
}

export interface ExitResult {
  /** When the member's private files will be erased (the trash's retention). */
  filesDeleteAt: string;
}

type ExitKind = 'remove' | 'leave';

/** Roles, removal and leaving (A6c): each one transaction with its audit event. */
@Injectable()
export class MembersService {
  private readonly logger = new Logger('Members');

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  /** Removes another member: their private files go to the hidden trash, they get an email. */
  async remove(ctx: FamilyContext, memberId: string): Promise<{ removed: true } & ExitResult> {
    const result = await this.familyDb.run(ctx, async (trx) => {
      const owners = await lockOwners(trx, ctx.familyId);
      const target = await memberById(trx, ctx.familyId, memberId);
      const actor = await memberByUser(trx, ctx.familyId, ctx.userId);
      checkManage(actor, target);
      if (target.role === 'owner' && owners <= 1) throw lastOwner();
      return this.exit(trx, ctx, target, 'remove');
    });
    await this.tell(ctx.familyId, result.userId, 'remove', result.filesDeleteAt);
    return { removed: true, filesDeleteAt: result.filesDeleteAt.toISOString() };
  }

  /** The caller leaves the family; the last owner cannot. */
  async leave(ctx: FamilyContext): Promise<{ left: true } & ExitResult> {
    const result = await this.familyDb.run(ctx, async (trx) => {
      const owners = await lockOwners(trx, ctx.familyId);
      const me = await memberByUser(trx, ctx.familyId, ctx.userId);
      if (me.role === 'owner' && owners <= 1) throw lastOwner();
      return this.exit(trx, ctx, me, 'leave');
    });
    await this.tell(ctx.familyId, result.userId, 'leave', result.filesDeleteAt);
    return { left: true, filesDeleteAt: result.filesDeleteAt.toISOString() };
  }

  /** What leaving would mean for the caller: their own private files, and whether they may. */
  async leavePreview(
    ctx: FamilyContext,
  ): Promise<{ privateFiles: number; lastOwner: boolean } & ExitResult> {
    return this.familyDb.run(ctx, async (trx) => {
      const me = await trx
        .selectFrom('member')
        .select('role')
        .where('organizationId', '=', ctx.familyId)
        .where('userId', '=', ctx.userId)
        .executeTakeFirst();
      const owners = await trx
        .selectFrom('member')
        .select('id')
        .where('organizationId', '=', ctx.familyId)
        .where('role', '=', 'owner')
        .execute();
      return {
        privateFiles: await countPrivateFiles(trx, ctx.familyId, ctx.userId),
        lastOwner: me?.role === 'owner' && owners.length <= 1,
        filesDeleteAt: new Date(Date.now() + TRASH_DAYS * DAY_MS).toISOString(),
      };
    });
  }

  /**
   * The member leaves the family: private files to the hidden trash, the member row deleted,
   * sessions that had the family active let go of it, the audit event. In the caller's transaction.
   */
  private async exit(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    target: MemberRow,
    kind: ExitKind,
  ): Promise<{ userId: string; filesDeleteAt: Date }> {
    const now = new Date();
    await trashPrivateFiles(trx, ctx.familyId, target.userId, ctx.userId, now);
    await hidePrivateAlbums(trx, ctx.familyId, target.userId, now);
    await dropMemberExports(trx, ctx.familyId, target.userId);
    await trx.deleteFrom('member').where('id', '=', target.id).execute();
    // Their open sessions move to the family they joined first among those left, or to none.
    const next = await trx
      .selectFrom('member')
      .select('organizationId')
      .where('userId', '=', target.userId)
      .orderBy('createdAt')
      .orderBy('id')
      .executeTakeFirst();
    await trx
      .updateTable('session')
      .set({ activeOrganizationId: next?.organizationId ?? null })
      .where('userId', '=', target.userId)
      .where('activeOrganizationId', '=', ctx.familyId)
      .execute();
    await recordAuditEvent(trx, {
      familyId: ctx.familyId,
      actorId: ctx.userId,
      action: kind === 'remove' ? 'member.remove' : 'member.leave',
      targetType: 'user',
      targetId: target.userId,
      params: { role: target.role },
    });
    return { userId: target.userId, filesDeleteAt: new Date(now.getTime() + TRASH_DAYS * DAY_MS) };
  }

  /** The email after the commit; a failed send is logged, the change stands. */
  private async tell(familyId: string, userId: string, kind: ExitKind, filesDeleteAt: Date) {
    try {
      const user = await this.db
        .selectFrom('user')
        .select(['email', 'locale'])
        .where('id', '=', userId)
        .executeTakeFirstOrThrow();
      const family = await this.db
        .selectFrom('organization')
        .select('name')
        .where('id', '=', familyId)
        .executeTakeFirstOrThrow();
      const mail = {
        email: user.email,
        locale: user.locale,
        familyName: family.name,
        filesDeleteAt,
        url: `${publicUrl()}/private-files/${familyId}`,
      };
      await (kind === 'remove' ? this.mailer.memberRemoved(mail) : this.mailer.memberLeft(mail));
    } catch (error) {
      this.logger.error(`The ${kind} email to user ${userId} was not sent: ${String(error)}`);
    }
  }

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
      if (!permissionsOf(role).includes('archive:export')) {
        await dropFamilyExports(trx, ctx.familyId, target.userId);
      }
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

  /** The family's members, oldest first. Birthdays show month and day only: the year is private. */
  async list(ctx: FamilyContext): Promise<FamilyMemberView[]> {
    const rows = await this.familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('member')
        .innerJoin('user', 'user.id', 'member.userId')
        .leftJoin('person', (join) =>
          join
            .onRef('person.userId', '=', 'member.userId')
            .onRef('person.familyId', '=', 'member.organizationId'),
        )
        .select([
          'member.id',
          'member.userId',
          'user.name',
          'user.email',
          'member.role',
          'member.createdAt',
          sql<string | null>`to_char(${sql.ref('user.birthday')}, 'MM-DD')`.as('birthday'),
          'person.id as personId',
        ])
        .where('member.organizationId', '=', ctx.familyId)
        .orderBy('member.createdAt')
        .orderBy('member.id')
        .execute(),
    );
    return rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt).toISOString() }));
  }

  /** The caller has read who joined them: `/me` stops naming the newcomers. */
  async newcomersSeen(ctx: FamilyContext): Promise<void> {
    await newcomersSeen(this.db, ctx.familyId, ctx.userId);
  }

  /** Renames the active family; an unchanged name writes nothing. */
  async rename(ctx: FamilyContext, name: string): Promise<{ id: string; name: string }> {
    return this.familyDb.run(ctx, async (trx) => {
      const family = await trx
        .selectFrom('organization')
        .select(['id', 'name'])
        .where('id', '=', ctx.familyId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (family.name === name) return family;
      await trx.updateTable('organization').set({ name }).where('id', '=', family.id).execute();
      await recordAuditEvent(trx, {
        familyId: ctx.familyId,
        actorId: ctx.userId,
        action: 'family.rename',
        targetType: 'family',
        targetId: family.id,
        params: { from: family.name, to: name },
      });
      return { id: family.id, name };
    });
  }
}
