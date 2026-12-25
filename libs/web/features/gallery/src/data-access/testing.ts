// Test factories for albums: tests only.
import type { Album, AlbumItem } from '@swarm-keeper/api-client';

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

export const anAlbumItem = (id: string, change: Partial<AlbumItem> = {}): AlbumItem => ({
  id,
  kind: 'photo',
  status: 'ready',
  width: 300,
  height: 200,
  durationMs: null,
  takenAt: null,
  sortAt: '2024-03-01T10:00:00.000',
  originalName: `${id}.jpg`,
  canDelete: true,
  visibility: 'family',
  canChangeVisibility: true,
  favorite: false,
  canRemove: true,
  ...change,
});
