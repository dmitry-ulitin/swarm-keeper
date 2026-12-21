// Test helpers for the downloads feature (not exported from the library).
import { readFileSync } from 'node:fs';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import { of } from 'rxjs';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
  'downloads/en': json('src/i18n/downloads/en.json'),
  'downloads/ru': json('src/i18n/downloads/ru.json'),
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

export const FEATURE = '../../libs/web/features/downloads/src/feature';
export const UI = '../../libs/web/features/downloads/src/ui';
