import type { SchemaObject } from '@nestjs/swagger';
import { PICTURE_VERSION, ref } from '../assets/index.js';

const id: SchemaObject = { type: 'string', format: 'uuid' };
const nullableId: SchemaObject = { ...id, nullable: true };
const nullableInteger: SchemaObject = { type: 'integer', nullable: true };
const day: SchemaObject = { type: 'string', format: 'date', nullable: true };
const pictureVersion: SchemaObject = { type: 'integer', description: PICTURE_VERSION };
const status: SchemaObject = { type: 'string', enum: ['processing', 'ready', 'failed'] };

/** Schemas of the link routes, merged into the document's components. */
export const LINKS_SCHEMAS: Record<string, SchemaObject> = {
  AlbumLink: {
    type: 'object',
    required: ['url', 'openedAt', 'openedBy', 'hidden'],
    properties: {
      url: {
        type: 'string',
        nullable: true,
        description: 'The link; null for an author who may only close it',
      },
      openedAt: { type: 'string', format: 'date-time' },
      openedBy: { type: 'string', nullable: true, description: "That person's account name" },
      hidden: {
        type: 'integer',
        description: 'Photos and videos of the album the caller sees and friends do not',
      },
    },
  },
  GuestAlbum: {
    type: 'object',
    required: ['title', 'count', 'firstDay', 'lastDay', 'cover', 'tooLarge'],
    properties: {
      title: { type: 'string' },
      count: { type: 'integer' },
      firstDay: { ...day, description: 'First day of capture; items without one are left out' },
      lastDay: day,
      cover: {
        type: 'object',
        nullable: true,
        required: ['id', 'pictureVersion'],
        properties: { id, pictureVersion },
      },
      tooLarge: { type: 'boolean', description: 'Too large to download as one ZIP' },
    },
  },
  GuestItem: {
    type: 'object',
    required: [
      'id',
      'kind',
      'status',
      'mime',
      'width',
      'height',
      'durationMs',
      'takenAt',
      'pictureVersion',
      'video',
    ],
    properties: {
      id,
      kind: { type: 'string', enum: ['photo', 'video'] },
      status,
      mime: { type: 'string', description: 'Of the file shown' },
      width: nullableInteger,
      height: nullableInteger,
      durationMs: nullableInteger,
      takenAt: {
        type: 'object',
        nullable: true,
        required: ['local', 'offset'],
        properties: {
          local: { type: 'string', description: 'Wall-clock time as shot, without a zone' },
          offset: { ...nullableInteger, description: 'Minutes, when the file states them' },
        },
      },
      pictureVersion,
      video: {
        type: 'object',
        nullable: true,
        required: ['status'],
        properties: { status },
      },
    },
  },
  GuestPage: {
    type: 'object',
    required: ['items', 'nextCursor'],
    properties: {
      items: { type: 'array', items: ref('GuestItem') },
      nextCursor: { type: 'string', nullable: true },
    },
  },
  GuestView: {
    type: 'object',
    required: ['item', 'previous', 'next'],
    properties: { item: ref('GuestItem'), previous: nullableId, next: nullableId },
  },
  GuestZip: {
    type: 'object',
    required: ['id', 'status', 'done', 'total', 'size'],
    properties: {
      id: {
        ...nullableId,
        description: 'Null while waiting: another ZIP is being made, ask again later',
      },
      status: {
        type: 'string',
        enum: ['waiting', 'queued', 'building', 'ready', 'failed', 'outdated'],
      },
      done: { type: 'integer', description: 'Files packed so far' },
      total: { type: 'integer' },
      size: { ...nullableInteger, description: 'Bytes of the ZIP, once ready' },
    },
  },
};
