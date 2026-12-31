// Test helpers for the people feature (not exported from the library).
import { readFileSync } from 'node:fs';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import { of } from 'rxjs';
import type { FaceGroup, FaceGroupPage, Person, PersonCard } from '../data-access';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
  'people/en': json('src/i18n/people/en.json'),
  'people/ru': json('src/i18n/people/ru.json'),
};

class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return of(files[path] ?? {});
  }
}
export const fileLoader = { provide: TRANSLOCO_LOADER, useClass: FileLoader };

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

export const FEATURE = '../../libs/web/features/people/src/feature';
export const UI = '../../libs/web/features/people/src/ui';

export const VIEWER = ['asset:read'];
export const MEMBER = [...VIEWER, 'asset:create', 'asset:delete'];
export const ADMIN = [...MEMBER, 'asset:manage', 'member:update', 'invitation:create'];

/** Someone in the list, with only a name unless told more. */
export const person = (id: string, name: string, change: Partial<Person> = {}): Person => ({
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
  ...change,
});

export const card = (id: string, name: string, change: Partial<PersonCard> = {}): PersonCard => ({
  ...person(id, name),
  suggestedCount: 0,
  birthSurname: null,
  note: null,
  contacts: [],
  version: 'v1',
  account: null,
  ...change,
});

/** A group of `count` faces, the best six of them listed: `<name>-1`, `<name>-2`… */
export const group = (name: string, count: number, who: string | null = null): FaceGroup => ({
  key: who === null ? `g:${name}` : `p:${name}`,
  person: who === null ? null : { id: name, name: who },
  count,
  faces: faces(name, 1, Math.min(count, 6)),
});

export const faces = (name: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    id: `${name}-${from + i}`,
    assetId: `photo-${name}-${from + i}`,
    pictureVersion: 3,
    ...{ x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
  }));

/** A page of new faces; the numbers are of its own groups unless told otherwise. */
export const facePage = (
  groups: FaceGroup[],
  change: Partial<FaceGroupPage> = {},
): FaceGroupPage => ({
  asOf: '2026-12-27T10:00:00.000Z',
  groups,
  nextCursor: null,
  total: groups.length,
  rare: 0,
  waiting: 0,
  ...change,
});

/** Lets promises run while a request is pending (whenStable would wait for it). */
export const tick = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve));
};
