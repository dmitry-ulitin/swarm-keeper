// Test helpers for the shared-album feature (not exported from the library).
import { readFileSync } from 'node:fs';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import { of } from 'rxjs';
import type { GuestAlbum, GuestItem } from '../data-access';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
  'shared-album/en': json('src/i18n/shared-album/en.json'),
  'shared-album/ru': json('src/i18n/shared-album/ru.json'),
};

class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return of(files[path] ?? {});
  }
}
export const fileLoader = { provide: TRANSLOCO_LOADER, useClass: FileLoader };

export const aGuestAlbum = (change: Partial<GuestAlbum> = {}): GuestAlbum => ({
  title: 'Baikal, summer 2026',
  count: 48,
  firstDay: '2026-07-03',
  lastDay: '2026-07-09',
  cover: { id: 'cover', pictureVersion: 2 },
  tooLarge: false,
  ...change,
});

export const aGuestItem = (id: string, change: Partial<GuestItem> = {}): GuestItem => ({
  id,
  kind: 'photo',
  status: 'ready',
  width: 300,
  height: 200,
  durationMs: null,
  takenAt: null,
  pictureVersion: 0,
  video: null,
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

export const FEATURE = '../../libs/web/features/shared-album/src/feature';
export const UI = '../../libs/web/features/shared-album/src/ui';
