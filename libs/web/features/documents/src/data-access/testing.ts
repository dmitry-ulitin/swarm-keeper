// Test helpers for the documents feature (not exported from the library).
import { readFileSync } from 'node:fs';
import { TRANSLOCO_LOADER, type Translation } from '@jsverse/transloco';
import type { DocumentSummary } from '@swarm-keeper/api-client';
import { of } from 'rxjs';

/** The documents' English strings from their file (ng test runs from apps/web). */
export const englishStrings = {
  provide: TRANSLOCO_LOADER,
  useValue: {
    getTranslation: (path: string) =>
      of<Translation>(
        path === 'documents/en'
          ? JSON.parse(readFileSync('src/i18n/documents/en.json', 'utf8'))
          : {},
      ),
  },
};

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
