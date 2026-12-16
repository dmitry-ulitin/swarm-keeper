import { ForbiddenException } from '@nestjs/common';
import type { FamilyRole } from '@swarm-keeper/permissions';

export const CANNOT_MANAGE_SELF = 'CANNOT_MANAGE_SELF';
export const LAST_OWNER = 'LAST_OWNER';

const forbidden = (code: string) => new ForbiddenException({ code, params: {} });

/**
 * Whether the actor may change the target's role (to `newRole`) or remove them: never
 * themselves; only an owner touches an owner; only an owner grants the owner role.
 * The role matrix (`member:update`, `member:delete`) is checked by the route already.
 */
export function checkManage(
  actor: { userId: string; role: FamilyRole },
  target: { userId: string; role: FamilyRole },
  newRole?: FamilyRole,
): void {
  if (actor.userId === target.userId) throw forbidden(CANNOT_MANAGE_SELF);
  if (actor.role !== 'owner' && (target.role === 'owner' || newRole === 'owner')) {
    throw forbidden('FORBIDDEN');
  }
}
