import { BadRequestException, Body, Controller, Get, Inject, Patch } from '@nestjs/common';
import { type FamilyRole, isFamilyRole } from '@swarm-keeper/permissions';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';
import { sql } from 'kysely';
import { DATABASE, type Database } from '../../database/index.js';
import { ApiErrors, ref } from './openapi.js';
import { ensureCard } from './member-card.js';
import { newcomersOf } from './newcomers.js';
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
  families: { id: string; name: string; role: string; memberCount: number }[];
  activeFamilyId: string | null;
  role: FamilyRole | null;
  permissions: string[];
  twoFactorRequired: boolean;
  /** Who joined the active family since the caller was alone in it, until they have read it. */
  newcomers: string[];
  /** The caller's card in the active family. */
  personId: string | null;
}

/** How many people the joined `organization` row has. */
const MEMBER_COUNT = sql<number>`(select count(*)::int from member everyone where everyone.organization_id = organization.id)`;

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

export interface Profile {
  name: string;
}

const NAME_MAX = 100;

/** `{ name }`: a trimmed name of 1–100 characters. */
export function parseProfile(body: unknown): Profile {
  const input = (body ?? {}) as Record<string, unknown>;
  const invalid = (field: string) =>
    new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });
  if (input['name'] === undefined) throw invalid('body');
  const name = typeof input['name'] === 'string' ? input['name'].trim() : '';
  if (name.length === 0 || name.length > NAME_MAX) throw invalid('name');
  return { name };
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
      .select([
        'organization.id',
        'organization.name',
        'member.role',
        MEMBER_COUNT.as('memberCount'),
      ])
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
      newcomers: activeFamilyId ? await newcomersOf(this.db, activeFamilyId, userId) : [],
      // Made here if joining could not: it keeps nobody out.
      personId: activeFamilyId ? await ensureCard(this.db, activeFamilyId, userId) : null,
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

  /** The caller's name. Not archive data, so no audit event. */
  @Patch('profile')
  @ApiOperation({ operationId: 'setProfile', summary: 'Save your name' })
  @ApiBody({ schema: ref('ProfileInput') })
  @ApiOkResponse({ schema: ref('Profile') })
  @ApiErrors(400)
  async setProfile(@Session() session: UserSession, @Body() body: unknown): Promise<Profile> {
    const changes = parseProfile(body);
    return this.db
      .updateTable('user')
      .set({ ...changes, updatedAt: new Date() })
      .where('id', '=', session.user.id)
      .returning(['name'])
      .executeTakeFirstOrThrow();
  }
}
