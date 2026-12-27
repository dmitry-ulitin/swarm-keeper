// Test helpers for the gallery feature (not exported from the library).
import { readFileSync } from 'node:fs';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import type { Album, Person, TimelineItem } from '../data-access';
import { of } from 'rxjs';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
  'gallery/en': json('src/i18n/gallery/en.json'),
  'gallery/ru': json('src/i18n/gallery/ru.json'),
};

class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return of(files[path] ?? {});
  }
}
export const fileLoader = { provide: TRANSLOCO_LOADER, useClass: FileLoader };

export const tile = (
  id: string,
  sortAt: string,
  change: Partial<TimelineItem> = {},
): TimelineItem => ({
  id,
  kind: 'photo',
  status: 'ready',
  width: 300,
  height: 200,
  durationMs: null,
  takenAt: null,
  sortAt,
  originalName: `${id}.jpg`,
  canDelete: true,
  visibility: 'family',
  canChangeVisibility: true,
  favorite: false,
  ...change,
});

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

export const FEATURE = '../../libs/web/features/gallery/src/feature';
export const UI = '../../libs/web/features/gallery/src/ui';

export const anAlbum = (id: string, change: Partial<Album> = {}): Album => ({
  id,
  title: `Album ${id}`,
  visibility: 'family',
  authorId: 'me',
  coverAssetId: null,
  count: 0,
  ownPrivateCount: 0,
  createdAt: '2026-12-01T10:00:00.000Z',
  canEdit: true,
  canDelete: true,
  canAdd: true,
  canChangeVisibility: true,
  ...change,
});

export const aPerson = (id: string, change: Partial<Person> = {}): Person => ({
  id,
  name: id,
  ...{ surname: null, firstName: null, middleName: null, birthDate: null, deathDate: null },
  ...{ documentCount: 0, photoCount: 0, faceId: null, userId: null },
  ...change,
});
