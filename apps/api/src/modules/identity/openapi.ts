import { applyDecorators } from '@nestjs/common';
import { ApiResponse, type SchemaObject } from '@nestjs/swagger';
import { FAMILY_ROLES } from '@swarm-keeper/permissions';

/** A reference to a component schema of the OpenAPI document. */
export const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

/** Error responses, each `{ code, params }` (the `ApiError` schema). */
export function ApiErrors(...statuses: number[]) {
  return applyDecorators(
    ...statuses.map((status) =>
      ApiResponse({ status, description: 'An error code with params', schema: ref('ApiError') }),
    ),
  );
}

/** Schemas of the identity routes, merged into the document's components. */
export const IDENTITY_SCHEMAS: Record<string, SchemaObject> = {
  Me: {
    type: 'object',
    required: [
      'user',
      'families',
      'activeFamilyId',
      'role',
      'permissions',
      'twoFactorRequired',
      'newcomers',
      'personId',
    ],
    properties: {
      user: {
        type: 'object',
        required: [
          'id',
          'name',
          'email',
          'locale',
          'uiSize',
          'twoFactorEnabled',
          'hasPassword',
          'birthday',
        ],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          email: { type: 'string' },
          locale: { type: 'string' },
          uiSize: { type: 'string' },
          twoFactorEnabled: { type: 'boolean', nullable: true },
          hasPassword: { type: 'boolean' },
          birthday: { type: 'string', format: 'date', nullable: true },
        },
      },
      families: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'name', 'role', 'memberCount'],
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            role: { type: 'string' },
            memberCount: { type: 'integer', description: 'People in the family' },
          },
        },
      },
      activeFamilyId: { type: 'string', nullable: true },
      role: { type: 'string', enum: [...FAMILY_ROLES], nullable: true },
      permissions: { type: 'array', items: { type: 'string' }, example: ['asset:read'] },
      twoFactorRequired: { type: 'boolean' },
      personId: {
        type: 'string',
        format: 'uuid',
        nullable: true,
        description: 'The caller’s card in the active family',
      },
      newcomers: {
        type: 'array',
        items: { type: 'string' },
        description: 'Names of those who joined since the caller was alone in the active family',
      },
    },
  },
  MemberRoleInput: {
    type: 'object',
    required: ['role'],
    properties: { role: { type: 'string', enum: [...FAMILY_ROLES] } },
  },
  MemberRoleResult: {
    type: 'object',
    required: ['id', 'role'],
    properties: {
      id: { type: 'string', description: 'The member row' },
      role: { type: 'string', enum: [...FAMILY_ROLES] },
    },
  },
  MemberRemoved: {
    type: 'object',
    required: ['removed', 'filesDeleteAt'],
    properties: {
      removed: { type: 'boolean', enum: [true] },
      filesDeleteAt: {
        type: 'string',
        format: 'date-time',
        description: 'When the member’s private files will be erased, unless they come back',
      },
    },
  },
  LeaveResult: {
    type: 'object',
    required: ['left', 'filesDeleteAt'],
    properties: {
      left: { type: 'boolean', enum: [true] },
      filesDeleteAt: { type: 'string', format: 'date-time' },
    },
  },
  LeavePreview: {
    type: 'object',
    required: ['privateFiles', 'lastOwner', 'filesDeleteAt'],
    properties: {
      privateFiles: {
        type: 'integer',
        description: 'The caller’s own live private files, which would go with them',
      },
      lastOwner: { type: 'boolean', description: 'The last owner cannot leave' },
      filesDeleteAt: { type: 'string', format: 'date-time' },
    },
  },
  PreferencesInput: {
    type: 'object',
    properties: {
      locale: { type: 'string', enum: ['en', 'ru'] },
      uiSize: { type: 'string', enum: ['compact', 'large'] },
    },
  },
  Preferences: {
    type: 'object',
    required: ['locale', 'uiSize'],
    properties: {
      locale: { type: 'string', enum: ['en', 'ru'] },
      uiSize: { type: 'string', enum: ['compact', 'large'] },
    },
  },
  ProfileInput: {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 100 },
      birthday: { type: 'string', format: 'date', nullable: true },
    },
  },
  Profile: {
    type: 'object',
    required: ['name', 'birthday'],
    properties: {
      name: { type: 'string' },
      birthday: { type: 'string', format: 'date', nullable: true },
    },
  },
  FamilyMember: {
    type: 'object',
    required: ['id', 'userId', 'name', 'email', 'role', 'createdAt', 'birthday', 'personId'],
    properties: {
      id: { type: 'string' },
      userId: { type: 'string' },
      name: { type: 'string' },
      email: { type: 'string' },
      role: { type: 'string' },
      createdAt: { type: 'string', format: 'date-time' },
      birthday: {
        type: 'string',
        nullable: true,
        pattern: '^\\d{2}-\\d{2}$',
        description: 'Month and day (MM-DD); the year stays private',
      },
      personId: { type: 'string', format: 'uuid', nullable: true, description: 'Their card' },
    },
  },
  FamilyNameInput: {
    type: 'object',
    required: ['name'],
    properties: { name: { type: 'string', minLength: 1, maxLength: 100 } },
  },
  FamilyName: {
    type: 'object',
    required: ['id', 'name'],
    properties: { id: { type: 'string' }, name: { type: 'string' } },
  },
  SessionView: {
    type: 'object',
    required: ['id', 'userAgent', 'ipAddress', 'createdAt', 'updatedAt', 'current'],
    properties: {
      id: { type: 'string' },
      userAgent: { type: 'string', nullable: true },
      ipAddress: { type: 'string', nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
      current: { type: 'boolean' },
    },
  },
  InvitationView: {
    type: 'object',
    required: ['email', 'familyName', 'inviterName', 'role', 'locale', 'expiresAt', 'hasAccount'],
    properties: {
      email: { type: 'string' },
      familyName: { type: 'string' },
      inviterName: { type: 'string' },
      role: { type: 'string' },
      locale: { type: 'string', enum: ['en', 'ru'] },
      expiresAt: { type: 'string', format: 'date-time' },
      hasAccount: { type: 'boolean' },
    },
  },
};
