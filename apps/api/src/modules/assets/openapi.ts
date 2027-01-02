import { applyDecorators } from '@nestjs/common';
import { ApiResponse, type SchemaObject } from '@nestjs/swagger';

/** A reference to a component schema of the OpenAPI document. */
export const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

/** Error responses, each `{ code, params }` (the `ApiError` schema). */
export function ApiErrors(...statuses: number[]) {
  return applyDecorators(
    ...statuses.map((status) =>
      ApiResponse({ status, description: 'An error code with params', schema: ref('ApiError') }),
    ),
  );
}

const nullable = (type: SchemaObject['type']): SchemaObject => ({ type, nullable: true });
const LOCAL_TIME = { type: 'string', example: '2024-03-01T10:00:00.000' } satisfies SchemaObject;

export const PICTURE_VERSION =
  'Changes with the picture shown: add it to the URLs of its previews as `v`';

/** Schemas of the archive routes, merged into the document's components. */
export const ASSETS_SCHEMAS: Record<string, SchemaObject> = {
  IdsInput: {
    type: 'object',
    required: ['ids'],
    properties: {
      ids: {
        type: 'array',
        minItems: 1,
        maxItems: 500,
        items: { type: 'string', format: 'uuid' },
      },
    },
  },
  TrashItem: {
    allOf: [
      ref('TimelineItem'),
      {
        type: 'object',
        required: ['deletedAt', 'expiresAt', 'deletedBy'],
        properties: {
          deletedAt: { type: 'string', format: 'date-time' },
          expiresAt: {
            type: 'string',
            format: 'date-time',
            description: 'When the nightly purge deletes it for good (30 days after deletedAt)',
          },
          deletedBy: {
            type: 'object',
            nullable: true,
            required: ['name'],
            properties: { name: { type: 'string' } },
          },
        },
      },
    ],
  },
  TrashPage: {
    type: 'object',
    required: ['items', 'nextCursor'],
    properties: {
      items: { type: 'array', items: ref('TrashItem') },
      nextCursor: { type: 'string', nullable: true },
    },
  },
  PurgeResult: {
    type: 'object',
    required: ['purged'],
    properties: { purged: { type: 'array', items: { type: 'string', format: 'uuid' } } },
  },
  EmptyResult: {
    type: 'object',
    required: ['purged'],
    properties: {
      purged: { type: 'integer', description: 'How many items were deleted for good' },
    },
  },
  VisibilityInput: {
    type: 'object',
    required: ['ids', 'visibility'],
    properties: {
      ids: {
        type: 'array',
        minItems: 1,
        maxItems: 500,
        items: { type: 'string', format: 'uuid' },
      },
      visibility: { type: 'string', enum: ['private', 'family'] },
      leaveAlbums: {
        type: 'boolean',
        description:
          'With private: take the photos out of the family albums they are in; else such a request is IN_FAMILY_ALBUMS',
      },
    },
  },
  FamilyAlbumsOfAssets: {
    type: 'object',
    required: ['albums'],
    properties: {
      albums: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'title', 'assetIds'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            title: { type: 'string' },
            assetIds: {
              type: 'array',
              items: { type: 'string', format: 'uuid' },
              description: 'Those of the assets asked about that the album holds',
            },
          },
        },
      },
    },
  },
  FavoriteInput: {
    type: 'object',
    required: ['ids', 'favorite'],
    properties: {
      ids: {
        type: 'array',
        minItems: 1,
        maxItems: 500,
        items: { type: 'string', format: 'uuid' },
      },
      favorite: { type: 'boolean' },
    },
  },
  FavoriteResult: {
    type: 'object',
    required: ['changed'],
    properties: {
      changed: {
        type: 'array',
        items: { type: 'string', format: 'uuid' },
        description: 'The photos and videos whose star changed',
      },
    },
  },
  VisibilityResult: {
    type: 'object',
    required: ['changed'],
    properties: {
      changed: {
        type: 'array',
        items: { type: 'string', format: 'uuid' },
        description: 'The assets whose visibility changed',
      },
    },
  },
  KindInput: {
    type: 'object',
    required: ['ids', 'kind'],
    properties: {
      ids: {
        type: 'array',
        minItems: 1,
        maxItems: 500,
        items: { type: 'string', format: 'uuid' },
      },
      kind: { type: 'string', enum: ['document', 'photo'] },
    },
  },
  KindResult: {
    type: 'object',
    required: ['changed'],
    properties: {
      changed: {
        type: 'array',
        items: { type: 'string', format: 'uuid' },
        description: 'The assets whose kind changed',
      },
    },
  },
  DeleteResult: {
    type: 'object',
    required: ['deleted'],
    properties: { deleted: { type: 'array', items: { type: 'string', format: 'uuid' } } },
  },
  RestoreResult: {
    type: 'object',
    required: ['restored', 'alreadyLive'],
    properties: {
      restored: { type: 'array', items: { type: 'string', format: 'uuid' } },
      alreadyLive: {
        type: 'array',
        description: 'Dropped from the trash: the owner already has these bytes in the archive',
        items: { type: 'string', format: 'uuid' },
      },
    },
  },
  TimelineItem: {
    type: 'object',
    required: [
      'id',
      'kind',
      'status',
      'width',
      'height',
      'durationMs',
      'takenAt',
      'sortAt',
      'originalName',
      'canDelete',
      'visibility',
      'canChangeVisibility',
      'favorite',
      'pictureVersion',
    ],
    properties: {
      id: { type: 'string', format: 'uuid' },
      kind: {
        type: 'string',
        enum: ['photo', 'video', 'document'],
        description: 'document appears only in the trash',
      },
      status: { type: 'string', enum: ['processing', 'ready', 'failed'] },
      width: nullable('integer'),
      height: nullable('integer'),
      durationMs: nullable('integer'),
      takenAt: {
        type: 'object',
        nullable: true,
        description: 'Capture time as shot (wall clock), and its offset in minutes when known',
        required: ['local', 'offset'],
        properties: { local: LOCAL_TIME, offset: nullable('integer') },
      },
      sortAt: {
        ...LOCAL_TIME,
        description: 'Capture time, else file date, else upload time (the last two at UTC)',
      },
      originalName: { type: 'string' },
      canDelete: { type: 'boolean', description: 'Whether the caller may move it to the trash' },
      visibility: {
        type: 'string',
        enum: ['private', 'family'],
        description: 'Who sees it: its owner only, or the whole family',
      },
      canChangeVisibility: {
        type: 'boolean',
        description: 'Whether the caller may change who sees it',
      },
      favorite: { type: 'boolean', description: 'The caller’s own favorite; never in the trash' },
      pictureVersion: { type: 'integer', description: PICTURE_VERSION },
    },
  },
  TimelinePage: {
    type: 'object',
    required: ['items', 'nextCursor'],
    properties: {
      items: { type: 'array', items: ref('TimelineItem') },
      nextCursor: { ...nullable('string'), description: 'Pass back as cursor; null at the end' },
    },
  },
  TimelineMonth: {
    type: 'object',
    required: ['month', 'photos', 'videos', 'ratio'],
    properties: {
      month: { type: 'string', example: '2024-03' },
      photos: { type: 'integer' },
      videos: { type: 'integer' },
      ratio: {
        type: 'number',
        description:
          'Sum of width / height over the items, each at most 4, and 1 for one without a size',
      },
    },
  },
  TimelineSummary: {
    type: 'object',
    required: ['months'],
    properties: { months: { type: 'array', items: ref('TimelineMonth') } },
  },
  TimelineCovers: {
    type: 'object',
    description: 'Newest first; a year or month with no preview to show yet is left out',
    required: ['years', 'months'],
    properties: {
      years: {
        type: 'array',
        items: {
          type: 'object',
          required: ['year', 'assetId', 'pictureVersion'],
          properties: {
            year: { type: 'string', example: '2024' },
            assetId: { type: 'string', format: 'uuid' },
            pictureVersion: { type: 'integer', description: PICTURE_VERSION },
          },
        },
      },
      months: {
        type: 'array',
        items: {
          type: 'object',
          required: ['month', 'assetId', 'pictureVersion'],
          properties: {
            month: { type: 'string', example: '2024-03' },
            assetId: { type: 'string', format: 'uuid' },
            pictureVersion: { type: 'integer', description: PICTURE_VERSION },
          },
        },
      },
    },
  },
  AssetPatch: {
    type: 'object',
    required: ['description'],
    properties: {
      description: {
        type: 'string',
        nullable: true,
        maxLength: 2000,
        description: 'Trimmed; an empty text or null takes it away',
      },
    },
  },
  PlaceName: {
    type: 'object',
    description:
      'The name of a town, a region or a country; the local one where a language has none',
    required: ['en', 'ru'],
    properties: { en: { type: 'string' }, ru: { type: 'string' } },
  },
  EditsInput: {
    type: 'object',
    required: ['turn'],
    properties: {
      turn: {
        type: 'integer',
        enum: [0, 90, 180, 270],
        description: 'The whole turn, clockwise from the uploaded file; 0 shows that file again',
      },
    },
  },
  Edits: {
    type: 'object',
    required: ['turn', 'wanted', 'failed', 'pictureVersion', 'width', 'height'],
    properties: {
      turn: {
        type: 'integer',
        enum: [0, 90, 180, 270],
        description: 'Degrees clockwise from the uploaded file, of the picture shown',
      },
      wanted: {
        type: 'integer',
        enum: [0, 90, 180, 270],
        nullable: true,
        description: 'The turn a copy is being made for',
      },
      failed: { type: 'boolean', description: 'The last copy asked for could not be made' },
      pictureVersion: { type: 'integer', description: PICTURE_VERSION },
      width: nullable('integer'),
      height: nullable('integer'),
    },
  },
  AssetDetails: {
    type: 'object',
    required: [
      'id',
      'kind',
      'originalName',
      'takenAt',
      'fileModifiedAt',
      'uploadedAt',
      'uploadedBy',
      'mime',
      'size',
      'width',
      'height',
      'durationMs',
      'camera',
      'place',
      'video',
      'canDelete',
      'visibility',
      'canChangeVisibility',
      'favorite',
      'description',
      'tags',
      'canDescribe',
      'edits',
    ],
    properties: {
      id: { type: 'string', format: 'uuid' },
      kind: { type: 'string', enum: ['photo', 'video'] },
      originalName: { type: 'string' },
      takenAt: {
        type: 'object',
        nullable: true,
        description: 'Capture time as shot (wall clock), and its offset in minutes when known',
        required: ['local', 'offset'],
        properties: { local: LOCAL_TIME, offset: nullable('integer') },
      },
      fileModifiedAt: { type: 'string', format: 'date-time', nullable: true },
      uploadedAt: { type: 'string', format: 'date-time' },
      uploadedBy: {
        type: 'object',
        nullable: true,
        description: "Null when the uploader's account is gone",
        required: ['name'],
        properties: { name: { type: 'string' } },
      },
      mime: { type: 'string' },
      size: { type: 'integer', description: 'Bytes of the file shown' },
      width: nullable('integer'),
      height: nullable('integer'),
      durationMs: nullable('integer'),
      edits: ref('Edits'),
      camera: {
        type: 'object',
        nullable: true,
        required: ['make', 'model', 'lens'],
        properties: {
          make: nullable('string'),
          model: nullable('string'),
          lens: nullable('string'),
        },
      },
      place: {
        type: 'object',
        nullable: true,
        description: 'Where it was taken; null when nobody says. Names are null when none is known',
        required: ['latitude', 'longitude', 'cell', 'town', 'region', 'country', 'byHand'],
        properties: {
          latitude: { type: 'number' },
          longitude: { type: 'number' },
          cell: {
            type: 'string',
            description: "Its cell on the map, as the timeline's `place` takes it",
            example: '24.8821760.5710848',
          },
          town: { allOf: [ref('PlaceName')], nullable: true },
          region: { allOf: [ref('PlaceName')], nullable: true },
          country: { allOf: [ref('PlaceName')], nullable: true },
          byHand: { type: 'boolean', description: 'Given by a person, not read from the file' },
        },
      },
      canDelete: { type: 'boolean', description: 'Whether the caller may move it to the trash' },
      visibility: {
        type: 'string',
        enum: ['private', 'family'],
        description: 'Who sees it: its owner only, or the whole family',
      },
      canChangeVisibility: {
        type: 'boolean',
        description: 'Whether the caller may change who sees it',
      },
      favorite: { type: 'boolean', description: 'The caller’s own favorite' },
      description: {
        type: 'string',
        nullable: true,
        description: 'What people wrote about it; plain text with line breaks',
      },
      tags: { type: 'array', items: { type: 'string' }, description: 'By name, any case' },
      canDescribe: {
        type: 'boolean',
        description: 'Whether the caller may change the description and tags',
      },
      video: {
        type: 'object',
        nullable: true,
        description: 'The 720p rendition the viewer plays; null for photos',
        required: ['status'],
        properties: { status: { type: 'string', enum: ['processing', 'ready', 'failed'] } },
      },
    },
  },
  AssetNeighbors: {
    type: 'object',
    required: ['previous', 'next'],
    properties: {
      previous: { type: 'string', format: 'uuid', nullable: true, description: 'Newer' },
      next: { type: 'string', format: 'uuid', nullable: true, description: 'Older' },
    },
  },
  UploadInitRequest: {
    type: 'object',
    required: ['size', 'mime', 'sha256', 'originalName'],
    properties: {
      size: { type: 'integer', minimum: 1 },
      mime: {
        type: 'string',
        description: 'image/*, video/* or application/pdf; image/svg+xml is refused',
      },
      sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      originalName: { type: 'string', maxLength: 255 },
      fileModifiedAt: {
        type: 'string',
        format: 'date-time',
        description: 'The file’s own modification time, ISO 8601 with a zone',
      },
      kind: {
        type: 'string',
        enum: ['photo', 'video', 'document'],
        description:
          'document makes an image a document (a PDF always is one); a video cannot be one. ' +
          'A document upload answers exists only for the caller’s own assets',
      },
    },
  },
  UploadInitExists: {
    type: 'object',
    required: ['status', 'assetId', 'kind'],
    properties: {
      status: { type: 'string', enum: ['exists'] },
      assetId: { type: 'string', format: 'uuid' },
      kind: { type: 'string', enum: ['photo', 'video', 'document'] },
    },
  },
  UploadInitStarted: {
    type: 'object',
    required: ['status', 'uploadId', 'partSize', 'parts'],
    properties: {
      status: { type: 'string', enum: ['upload'] },
      uploadId: { type: 'string', format: 'uuid' },
      partSize: { type: 'integer' },
      parts: { type: 'array', items: ref('PartUrl') },
    },
  },
  PartUrl: {
    type: 'object',
    required: ['partNumber', 'url'],
    properties: {
      partNumber: { type: 'integer', minimum: 1 },
      url: { type: 'string', description: 'Presigned PUT URL' },
    },
  },
  UploadPartsRequest: {
    type: 'object',
    required: ['partNumbers'],
    properties: { partNumbers: { type: 'array', items: { type: 'integer', minimum: 1 } } },
  },
  UploadPartsResult: {
    type: 'object',
    required: ['parts'],
    properties: { parts: { type: 'array', items: ref('PartUrl') } },
  },
  UploadCompleteRequest: {
    type: 'object',
    properties: {
      parts: {
        type: 'array',
        items: {
          type: 'object',
          required: ['partNumber', 'etag'],
          properties: { partNumber: { type: 'integer' }, etag: { type: 'string' } },
        },
      },
    },
  },
  UploadStatus: {
    type: 'object',
    required: ['status'],
    properties: {
      status: { type: 'string', enum: ['pending', 'verifying', 'done', 'failed'] },
      assetId: { type: 'string', format: 'uuid' },
      errorCode: { type: 'string', example: 'HASH_MISMATCH' },
    },
  },
};
