// Test helpers for the documents feature (not exported from the library).
import type { DocumentSummary } from '@swarm-keeper/api-client';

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
