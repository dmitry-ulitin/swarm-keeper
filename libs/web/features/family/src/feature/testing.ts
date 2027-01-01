// Test helpers for the family feature (not exported from the library).
import { readFileSync } from 'node:fs';
import { signal } from '@angular/core';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import type { FamilyMember, Shown } from '../data-access';
import type { AuthService, InvitationRow, MeResponse, PeopleApi } from '@swarm-keeper/web-core';
import { of } from 'rxjs';
import { vi } from 'vitest';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
  'family/en': json('src/i18n/family/en.json'),
  'family/ru': json('src/i18n/family/ru.json'),
};
export const familyText = (lang: 'en' | 'ru') =>
  files[`family/${lang}`] as {
    invitations: Record<string, string>;
    leave: Record<string, string>;
    none: string;
    errors: Record<string, string>;
  };
export const errorText = (lang: 'en' | 'ru') =>
  (files[lang] as { errors: { auth: Record<string, string> } }).errors.auth;

class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return of(files[path] ?? {});
  }
}
export const fileLoader = { provide: TRANSLOCO_LOADER, useClass: FileLoader };

export const ME: MeResponse = {
  user: {
    id: 'u-owner',
    name: 'Дмитрий',
    email: 'owner@example.test',
    locale: 'ru',
    uiSize: 'compact',
    twoFactorEnabled: true,
    hasPassword: true,
  },
  families: [{ id: 'f1', name: 'Ивановы', role: 'owner', memberCount: 4 }],
  activeFamilyId: 'f1',
  role: 'owner',
  permissions: [
    'member:create',
    'member:update',
    'member:delete',
    'invitation:create',
    'invitation:cancel',
    'organization:update',
  ],
  twoFactorRequired: false,
  newcomers: [],
  personId: null,
};

export const MEMBERS: FamilyMember[] = [
  {
    id: 'm1',
    userId: 'u-owner',
    name: 'Дмитрий',
    email: 'owner@example.test',
    role: 'owner',
    createdAt: '2026-11-23T10:00:00.000Z',
    personId: 'p-owner',
  },
  {
    id: 'm2',
    userId: 'u-anna',
    name: 'Анна',
    email: 'anna@example.test',
    role: 'member',
    createdAt: '2026-11-24T10:00:00.000Z',
    personId: null,
  },
];

export const PREVIEW = {
  privateFiles: 3,
  lastOwner: false,
  filesDeleteAt: '2027-01-15T10:00:00.000Z',
};

/** The same person with nobody else in the family. */
export const ALONE: MeResponse = {
  ...ME,
  families: [{ id: 'f1', name: 'Ивановы', role: 'owner', memberCount: 1 }],
};

export const NOTHING: Shown = {
  ...{ photos: 0, documents: 0, albums: 0, trash: 0, canHide: false },
  closedLinks: 0,
};

const person = (id: string, name: string, more: object = {}) => ({
  id,
  name,
  surname: null,
  firstName: null,
  middleName: null,
  birthDate: null,
  deathDate: null,
  documentCount: 0,
  photoCount: 0,
  faceId: null,
  faceVersion: 0,
  userId: null,
  ...more,
});

export const PEOPLE = [
  person('p-anna', 'Анна', { userId: 'u-anna' }),
  person('p-valya', 'Тётя Валя'),
  person('p-great', 'Прадед', { deathDate: '1943' }),
  person('p-yura', 'Юра'),
];

/** A stand-in PeopleApi with the family's people. */
export function fakePeople() {
  return { list: vi.fn<PeopleApi['list']>(async () => ({ people: PEOPLE })) };
}

/** A stand-in FamilyApi and MembersApi in one: every method is a vi.fn. */
export function fakeApi(preview = PREVIEW) {
  return {
    list: vi.fn(async () => MEMBERS),
    leavePreview: vi.fn(async () => preview),
    shown: vi.fn(async () => NOTHING),
    hideShown: vi.fn(async () => NOTHING),
    leave: vi.fn(async () => ({ left: true, filesDeleteAt: preview.filesDeleteAt })),
    rename: vi.fn(async (name: string) => ({ id: 'f1', name })),
    setRole: vi.fn(async (id: string, role: string) => ({ id, role })),
    remove: vi.fn(async () => ({ removed: true, filesDeleteAt: preview.filesDeleteAt })),
  };
}

const day = 86_400_000;
export const INVITATIONS: InvitationRow[] = [
  {
    id: 'i-valid',
    email: 'bob@example.test',
    role: 'member',
    status: 'pending',
    expiresAt: new Date(Date.now() + 7 * day).toISOString(),
    locale: 'en',
  },
  {
    id: 'i-expired',
    email: 'late@example.test',
    role: 'viewer',
    status: 'pending',
    expiresAt: new Date(Date.now() - day).toISOString(),
    locale: 'ru',
  },
  {
    id: 'i-accepted',
    email: 'anna@example.test',
    role: 'member',
    status: 'accepted',
    expiresAt: new Date(Date.now() + day).toISOString(),
    locale: 'ru',
  },
];

/** The same person as a viewer: sees the family, changes nothing. */
export const VIEWER: MeResponse = {
  ...ME,
  role: 'viewer',
  families: [{ id: 'f1', name: 'Ивановы', role: 'viewer', memberCount: 4 }],
  permissions: ['asset:read'],
};

/** A stand-in AuthService: every method is a vi.fn, signals are writable. */
export function fakeAuth(me: MeResponse = ME) {
  const state = signal<MeResponse | null>(me);
  return {
    state,
    user: () => state()?.user ?? null,
    role: () => state()?.role ?? null,
    activeFamily: () => state()?.families.find((f) => f.id === state()?.activeFamilyId) ?? null,
    personal: () =>
      state()?.families.find((f) => f.id === state()?.activeFamilyId)?.memberCount === 1,
    permissions: () => state()?.permissions ?? [],
    twoFactorRequired: () => state()?.twoFactorRequired ?? false,
    refresh: vi.fn(async () => undefined),
    listInvitations: vi.fn(async () => INVITATIONS),
    invite: vi.fn<AuthService['invite']>(async () => undefined),
    resendInvitation: vi.fn(async (row: InvitationRow) => void row),
    cancelInvitation: vi.fn(async (id: string) => void id),
  };
}

/** Template text left after removing markup, interpolations and control flow: must be empty. */
export function literalText(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/@let\s[^;]*;/g, '')
    .replace(/\{\{[\s\S]*?\}\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/@(?:else\s+if|[a-z]+)\s*(\((?:[^()]|\([^()]*\))*\))?\s*\{/gi, '')
    .replace(/[{}]/g, '')
    .trim();
}

export const FEATURE = '../../libs/web/features/family/src/feature';
