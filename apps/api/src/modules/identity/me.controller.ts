import { BadRequestException, Body, Controller, Get, Inject, Patch } from '@nestjs/common';
import { type FamilyRole, isFamilyRole } from '@swarm-keeper/permissions';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';
import { DATABASE, type Database } from '../../database/index.js';
import { ApiErrors, ref } from './openapi.js';
import { hasPassword } from './require-permission.js';
import { permissionsOf, twoFactorRequired } from './rules.js';

export interface MeResponse {
  user: {
    id: string;
    name: string;
    email: string;
    locale: string;
    uiSize: string;
    twoFactorEnabled: boolean | null;
    /** Has a password (`credential` account): only then can 2FA be turned on. */
    hasPassword: boolean;
  };
  families: { id: string; name: string; role: string }[];
  activeFamilyId: string | null;
  role: FamilyRole | null;
  permissions: string[];
  twoFactorRequired: boolean;
}

const LOCALES = ['en', 'ru'];
const UI_SIZES = ['compact', 'large'];

export interface Preferences {
  locale: string;
  uiSize: string;
}

/** `{ locale?, uiSize? }`, each one of the known values if present. */
export function parsePreferences(body: unknown): Partial<Preferences> {
  const input = (body ?? {}) as Record<string, unknown>;
  const out: Partial<Preferences> = {};
  for (const [field, allowed] of [
    ['locale', LOCALES],
    ['uiSize', UI_SIZES],
  ] as const) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !allowed.includes(value)) {
      throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });
    }
    out[field] = value;
  }
  return out;
}

/**
 * Who the caller is and what they may do in the active family. The UI hides actions with
 * `permissions`; the server checks every action again.
 */
@ApiTags('me')
@Controller('me')
export class MeController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get()
  @ApiOperation({ operationId: 'getMe', summary: 'The caller, their families and permissions' })
  @ApiOkResponse({ schema: ref('Me') })
  async me(@Session() session: UserSession): Promise<MeResponse> {
    const userId = session.user.id;
    const user = await this.db
      .selectFrom('user')
      .select(['id', 'name', 'email', 'locale', 'uiSize', 'twoFactorEnabled'])
      .where('id', '=', userId)
      .executeTakeFirstOrThrow();
    const families = await this.db
      .selectFrom('member')
      .innerJoin('organization', 'organization.id', 'member.organizationId')
      .select(['organization.id', 'organization.name', 'member.role'])
      .where('member.userId', '=', userId)
      .orderBy('member.createdAt')
      .execute();

    const sessionFamilyId = (session.session as { activeOrganizationId?: string | null })
      .activeOrganizationId;
    // A family the user is not (or no longer) in is not their active family.
    const active = families.find((family) => family.id === sessionFamilyId);
    const activeFamilyId = active?.id ?? null;
    const activeRole = active?.role;
    const role = isFamilyRole(activeRole) ? activeRole : null;
    const isAdmin = role === 'owner' || role === 'admin';
    const password = await hasPassword(this.db, userId);

    return {
      user: { ...user, hasPassword: password },
      families,
      activeFamilyId,
      role,
      permissions: role ? permissionsOf(role) : [],
      twoFactorRequired: isAdmin && twoFactorRequired(user, password),
    };
  }

  /** The interface language and size, kept in the profile so every device follows. */
  @Patch('preferences')
  @ApiOperation({ operationId: 'setPreferences', summary: 'Save the interface language and size' })
  @ApiBody({ schema: ref('PreferencesInput') })
  @ApiOkResponse({ schema: ref('Preferences') })
  @ApiErrors(400)
  async setPreferences(
    @Session() session: UserSession,
    @Body() body: unknown,
  ): Promise<Preferences> {
    const changes = parsePreferences(body);
    const userId = session.user.id;
    if (Object.keys(changes).length === 0) {
      return this.db
        .selectFrom('user')
        .select(['locale', 'uiSize'])
        .where('id', '=', userId)
        .executeTakeFirstOrThrow();
    }
    return this.db
      .updateTable('user')
      .set({ ...changes, updatedAt: new Date() })
      .where('id', '=', userId)
      .returning(['locale', 'uiSize'])
      .executeTakeFirstOrThrow();
  }
}
