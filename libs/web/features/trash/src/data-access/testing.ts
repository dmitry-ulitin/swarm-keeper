// Test helpers for the trash feature (not exported from the library).
import type { TrashItem } from '@swarm-keeper/api-client';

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
