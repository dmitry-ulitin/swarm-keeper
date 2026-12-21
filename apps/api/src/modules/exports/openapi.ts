import type { SchemaObject } from '@nestjs/swagger';
import { ref } from '../assets/index.js';

const ASSET_IDS = {
  type: 'array',
  items: { type: 'string', format: 'uuid' },
  minItems: 1,
  maxItems: 5000,
  description: 'Photos and videos to pack; those the caller does not see are left out',
} satisfies SchemaObject;
const ALBUM_ID = {
  type: 'string',
  format: 'uuid',
  description: 'Pack every item of this album the caller sees',
} satisfies SchemaObject;
const nullable = (schema: SchemaObject): SchemaObject => ({ ...schema, nullable: true });

/** Schemas of the export routes, merged into the document's components. */
export const EXPORTS_SCHEMAS: Record<string, SchemaObject> = {
  ExportEstimateInput: {
    type: 'object',
    description: 'Exactly one of assetIds and albumId',
    properties: { assetIds: ASSET_IDS, albumId: ALBUM_ID },
  },
  ExportInput: {
    type: 'object',
    description: 'Exactly one of assetIds and albumId',
    required: ['format'],
    properties: {
      assetIds: ASSET_IDS,
      albumId: ALBUM_ID,
      format: {
        type: 'string',
        enum: ['original', 'jpeg'],
        description:
          'jpeg: HEIC, RAW and other image formats become JPEG; the rest stay as they are',
      },
    },
  },
  ExportEstimate: {
    type: 'object',
    required: ['items', 'bytes'],
    properties: {
      items: { type: 'integer', description: 'Files the caller sees in the set' },
      bytes: { type: 'integer', format: 'int64', description: 'Their originals, in bytes' },
    },
  },
  Export: {
    type: 'object',
    required: [
      'id',
      'kind',
      'name',
      'format',
      'status',
      'done',
      'total',
      'skipped',
      'keptOriginal',
      'size',
      'error',
      'createdAt',
      'readyAt',
      'expiresAt',
    ],
    properties: {
      id: { type: 'string', format: 'uuid' },
      kind: { type: 'string', enum: ['selection', 'album'] },
      name: { type: 'string', description: 'The ZIP file name' },
      format: { type: 'string', enum: ['original', 'jpeg'] },
      status: { type: 'string', enum: ['queued', 'building', 'ready', 'failed', 'cancelled'] },
      done: { type: 'integer', description: 'Files handled so far' },
      total: { type: 'integer' },
      skipped: {
        type: 'integer',
        description: 'Files no longer available to the caller when the ZIP was built',
      },
      keptOriginal: {
        type: 'integer',
        description: 'Files that could not be converted and went as originals',
      },
      size: nullable({ type: 'integer', format: 'int64', description: 'The ZIP, when ready' }),
      error: nullable({
        type: 'string',
        enum: ['NOT_A_MEMBER', 'STORAGE_FAILED', 'PROCESSING_FAILED'],
      }),
      createdAt: { type: 'string', format: 'date-time' },
      readyAt: nullable({ type: 'string', format: 'date-time' }),
      expiresAt: nullable({
        type: 'string',
        format: 'date-time',
        description: 'When a ready ZIP is deleted',
      }),
    },
  },
  ExportList: {
    type: 'object',
    required: ['items'],
    properties: { items: { type: 'array', items: ref('Export') } },
  },
};
