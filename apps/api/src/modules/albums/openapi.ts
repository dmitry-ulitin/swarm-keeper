import type { SchemaObject } from '@nestjs/swagger';
import { ref, PICTURE_VERSION } from '../assets/index.js';

const VISIBILITY = { type: 'string', enum: ['private', 'family'] } satisfies SchemaObject;
const TITLE = { type: 'string', minLength: 1, maxLength: 200 } satisfies SchemaObject;

/** Schemas of the album routes, merged into the document's components. */
export const ALBUMS_SCHEMAS: Record<string, SchemaObject> = {
  Album: {
    type: 'object',
    required: [
      'id',
      'title',
      'visibility',
      'authorId',
      'coverAssetId',
      'coverPictureVersion',
      'count',
      'ownPrivateCount',
      'createdAt',
      'canEdit',
      'canDelete',
      'canAdd',
      'canChangeVisibility',
      'linkOpen',
      'canOpenLink',
      'canCloseLink',
    ],
    properties: {
      id: { type: 'string', format: 'uuid' },
      title: { type: 'string' },
      visibility: VISIBILITY,
      authorId: { type: 'string', format: 'uuid', nullable: true },
      coverAssetId: {
        type: 'string',
        format: 'uuid',
        nullable: true,
        description:
          'The chosen cover if the caller sees it, else the first photo added that they see',
      },
      coverPictureVersion: { type: 'integer', description: PICTURE_VERSION },
      count: { type: 'integer', description: 'Photos and videos in it the caller sees' },
      ownPrivateCount: {
        type: 'integer',
        description: "The caller's own private photos and videos in it",
      },
      createdAt: { type: 'string', format: 'date-time' },
      canEdit: { type: 'boolean', description: 'May rename it and pick its cover' },
      canDelete: { type: 'boolean' },
      canAdd: { type: 'boolean', description: 'May add photos to it' },
      canChangeVisibility: { type: 'boolean', description: 'The author: may switch who sees it' },
      linkOpen: { type: 'boolean', description: 'Friends without an account see it by a link' },
      canOpenLink: { type: 'boolean', description: 'May open that link and replace it' },
      canCloseLink: { type: 'boolean', description: 'May close it' },
    },
  },
  AlbumList: {
    type: 'object',
    required: ['albums'],
    properties: { albums: { type: 'array', items: ref('Album') } },
  },
  AlbumInput: {
    type: 'object',
    required: ['title', 'visibility'],
    properties: { title: TITLE, visibility: VISIBILITY },
  },
  AlbumPatch: {
    type: 'object',
    description: 'At least one of title, visibility and coverAssetId',
    properties: {
      title: TITLE,
      visibility: VISIBILITY,
      share: {
        type: 'boolean',
        description:
          "With visibility 'family': the caller's own private photos in the album become family too; else they are PRIVATE_PHOTOS",
      },
      coverAssetId: { type: 'string', format: 'uuid' },
    },
  },
  AlbumItem: {
    allOf: [
      ref('TimelineItem'),
      {
        type: 'object',
        required: ['canRemove'],
        properties: {
          canRemove: { type: 'boolean', description: 'May take it out of the album' },
        },
      },
    ],
  },
  AlbumPage: {
    type: 'object',
    required: ['items', 'nextCursor'],
    properties: {
      items: { type: 'array', items: ref('AlbumItem') },
      nextCursor: { type: 'string', nullable: true },
    },
  },
  AddAlbumAssetsInput: {
    type: 'object',
    required: ['ids'],
    properties: {
      ids: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'string', format: 'uuid' } },
      share: {
        type: 'boolean',
        description:
          "On a family album: the caller's own private ones become the family's; else they are PRIVATE_PHOTOS",
      },
    },
  },
  AddAlbumAssetsResult: {
    type: 'object',
    required: ['added', 'alreadyThere', 'shared'],
    properties: {
      added: { type: 'integer' },
      alreadyThere: { type: 'integer' },
      shared: {
        type: 'array',
        items: { type: 'string', format: 'uuid' },
        description: 'Ids that became visible to the family',
      },
    },
  },
  RemoveAlbumAssetsResult: {
    type: 'object',
    required: ['removed'],
    properties: { removed: { type: 'array', items: { type: 'string', format: 'uuid' } } },
  },
  Shown: {
    type: 'object',
    required: ['photos', 'documents', 'albums', 'trash', 'canHide', 'closedLinks'],
    properties: {
      photos: { type: 'integer', description: 'Photos and videos the family sees' },
      documents: { type: 'integer' },
      albums: { type: 'integer' },
      trash: {
        type: 'integer',
        description:
          "The caller's own in the trash that the family saw; whoever manages the archive sees them there",
      },
      canHide: {
        type: 'boolean',
        description: "Some of it is the caller's own and may become private",
      },
      closedLinks: {
        type: 'integer',
        description:
          'Links for friends closed by making albums private just now; 0 when only counted',
      },
    },
  },
  AlbumNeighbors: {
    type: 'object',
    required: ['previous', 'next', 'canRemove', 'isCover'],
    properties: {
      previous: { type: 'string', format: 'uuid', nullable: true, description: 'Older' },
      next: { type: 'string', format: 'uuid', nullable: true, description: 'Newer' },
      canRemove: { type: 'boolean', description: 'May take it out of the album' },
      isCover: { type: 'boolean', description: 'It is the cover the caller sees' },
    },
  },
};
