// Test helpers for the downloads feature (not exported from the library).
import type { Export } from '@swarm-keeper/api-client';

/** An export as the API answers it, queued unless `change` says otherwise. */
export const exported = (id: string, change: Partial<Export> = {}): Export => ({
  id,
  kind: 'selection',
  name: 'photos-2026-12-21.zip',
  format: 'original',
  status: 'queued',
  done: 0,
  total: 3,
  skipped: 0,
  keptOriginal: 0,
  size: null,
  error: null,
  createdAt: '2026-12-21T10:00:00.000Z',
  readyAt: null,
  expiresAt: null,
  parts: [],
  ...change,
});
