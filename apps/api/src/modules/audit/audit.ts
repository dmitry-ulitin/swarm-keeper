import type { Transaction } from 'kysely';
import type { DB } from '../../database/index.js';

export interface AuditEventInput {
  familyId: string;
  actorId: string | null;
  /** A code such as `asset.upload`; clients translate it. */
  action: string;
  targetType: string;
  targetId: string | null;
  params?: Record<string, unknown>;
}

/**
 * State-changing actions write an audit event in the same transaction as the change, so the log
 * and the data never disagree.
 */
export async function recordAuditEvent(trx: Transaction<DB>, e: AuditEventInput): Promise<void> {
  await trx
    .insertInto('auditEvent')
    .values({
      familyId: e.familyId,
      actorId: e.actorId,
      action: e.action,
      targetType: e.targetType,
      targetId: e.targetId,
      params: JSON.stringify(e.params ?? {}),
    })
    .execute();
}
