// Test helpers for the trash feature (not exported from the library).
import { readFileSync } from 'node:fs';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import { of } from 'rxjs';
import type { TrashItem } from '../data-access';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
  'trash/en': json('src/i18n/trash/en.json'),
  'trash/ru': json('src/i18n/trash/ru.json'),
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

export const FEATURE = '../../libs/web/features/trash/src/feature';
export const UI = '../../libs/web/features/trash/src/ui';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A trashed photo deleted at `deletedAt`, expiring 30 days later. */
export const trashed = (
  id: string,
  deletedAt: string,
  change: Partial<TrashItem> = {},
): TrashItem => ({
  id,
  kind: 'photo',
  status: 'ready',
  width: 300,
  height: 200,
  durationMs: null,
  takenAt: null,
  sortAt: '2024-03-02T10:00:00.000',
  originalName: `${id}.jpg`,
  canDelete: true,
  visibility: 'family',
  canChangeVisibility: false,
  favorite: false,
  pictureVersion: 0,
  deletedAt,
  expiresAt: new Date(Date.parse(deletedAt) + 30 * DAY_MS).toISOString(),
  deletedBy: { name: 'Marina' },
  ...change,
});
