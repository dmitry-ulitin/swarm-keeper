// Test helpers for the documents feature (not exported from the library).
import { readFileSync } from 'node:fs';
import { signal } from '@angular/core';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import { of } from 'rxjs';
import { vi } from 'vitest';
import type { DocumentSummary } from '../data-access';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
  'documents/en': json('src/i18n/documents/en.json'),
  'documents/ru': json('src/i18n/documents/ru.json'),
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

export const FEATURE = '../../libs/web/features/documents/src/feature';
export const UI = '../../libs/web/features/documents/src/ui';

/** A ready PDF document of the caller's, shown to the family. */
export const doc = (id: string, change: Partial<DocumentSummary> = {}): DocumentSummary => ({
  id,
  title: `Document ${id}`,
  date: null,
  tags: [],
  people: [],
  visibility: 'family',
  mine: true,
  status: 'ready',
  pageCount: 1,
  mime: 'application/pdf',
  createdAt: '2026-12-15T12:00:00.000Z',
  pictureVersion: 0,
  pdf: null,
  ...change,
});

/** `PictureTurns` as the page finds it: the test says how far each picture is turned. */
export class FakeTurns {
  private readonly turning = signal<Record<string, { angle: number; busy: boolean }>>({});
  private failed: (id: string) => void = () => undefined;
  readonly press = vi.fn();
  readonly follow = vi.fn();
  readonly flush = vi.fn();
  readonly retry = vi.fn();
  angle = (id: string) => this.turning()[id]?.angle ?? 0;
  busy = (id: string) => this.turning()[id]?.busy ?? false;
  onFailed = (listener: (id: string) => void) => (this.failed = listener);
  turn(id: string, angle: number, busy = angle > 0): void {
    this.turning.update((all) => ({ ...all, [id]: { angle, busy } }));
  }
  fail(id: string): void {
    this.turn(id, 0);
    this.failed(id);
  }
}
