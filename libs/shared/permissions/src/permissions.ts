import { createAccessControl } from 'better-auth/plugins/access';
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from 'better-auth/plugins/organization/access';

/**
 * Everything a family role can be allowed to do: Better Auth's organization
 * statements (organization, member, invitation, ...) plus the archive's own.
 *
 * For `asset` and `album`, `update` and `delete` mean the caller's own records, which every role has
 * (the service layer checks `owner_id`); `manage` is the right to change other
 * people's items. Private assets stay visible only to their owner whatever the role.
 *
 * `face` is about faces on family photos: `name` is saying who somebody is, `delete` takes a face
 * off the photo for everybody. On a private photo both are its owner's alone.
 */
export const statement = {
  ...defaultStatements,
  asset: ['read', 'create', 'update', 'delete', 'manage'],
  album: ['read', 'create', 'update', 'delete', 'manage'],
  face: ['name', 'delete'],
  archive: ['export', 'purge-trash'],
} as const;

export const ac = createAccessControl(statement);

const allArchiveItems = {
  asset: [...statement.asset],
  album: [...statement.album],
  face: [...statement.face],
  archive: [...statement.archive],
};

const ownItems = {
  asset: ['read', 'create', 'update', 'delete'],
  album: ['read', 'create', 'update', 'delete'],
  face: ['name', 'delete'],
} as const;

/** Matrix: docs/architecture/authentication.md, "Roles and permissions". */
export const roles = {
  owner: ac.newRole({ ...ownerAc.statements, ...allArchiveItems }),
  admin: ac.newRole({ ...adminAc.statements, ...allArchiveItems }),
  member: ac.newRole({ ...memberAc.statements, ...ownItems }),
  // No `create`: a viewer brings nothing in, but what they brought before is theirs to change.
  viewer: ac.newRole({
    asset: ['read', 'update', 'delete'],
    album: ['read', 'update', 'delete'],
    face: ['name'],
  }),
};

export type FamilyRole = keyof typeof roles;

export const FAMILY_ROLES: readonly FamilyRole[] = ['owner', 'admin', 'member', 'viewer'];

/** Guards role strings read from storage, e.g. `member.role`. */
export function isFamilyRole(value: unknown): value is FamilyRole {
  return typeof value === 'string' && (FAMILY_ROLES as readonly string[]).includes(value);
}
