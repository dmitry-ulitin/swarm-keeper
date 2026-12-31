import type { SchemaObject } from '@nestjs/swagger';
import { ref, PICTURE_VERSION } from '../assets/index.js';
import { MAX_FACES, MIN_SIDE } from './target-input.js';

const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const count: SchemaObject = { type: 'integer', minimum: 0 };
const nextCursor: SchemaObject = { type: 'string', nullable: true };
const person: SchemaObject = {
  type: 'object',
  nullable: true,
  required: ['id', 'name'],
  properties: { id: uuid, name: { type: 'string' } },
};
const side: SchemaObject = { type: 'number', minimum: 0, maximum: 1 };

/** Schemas of the faces routes, merged into the document's components. */
export const FACES_SCHEMAS: Record<string, SchemaObject> = {
  FaceRef: {
    type: 'object',
    description: 'A face and its place on the upright photo, in fractions of its sides',
    required: ['id', 'assetId', 'pictureVersion', 'x', 'y', 'w', 'h'],
    properties: {
      id: uuid,
      assetId: uuid,
      pictureVersion: { type: 'integer', description: PICTURE_VERSION },
      x: side,
      y: side,
      w: side,
      h: side,
    },
  },
  FaceGroup: {
    type: 'object',
    required: ['key', 'person', 'count', 'faces'],
    properties: {
      key: {
        type: 'string',
        description: '`p:<personId>`: a suggestion; `g:<groupId>`: a nameless group',
      },
      person: { ...person, description: 'Who is suggested; null: who is this?' },
      count: { type: 'integer', minimum: 1, description: 'Its faces the caller sees' },
      faces: { type: 'array', maxItems: 6, items: ref('FaceRef'), description: 'The best ones' },
    },
  },
  FaceGroupPage: {
    type: 'object',
    required: ['asOf', 'groups', 'nextCursor', 'total', 'rare', 'waiting'],
    properties: {
      asOf: {
        type: 'string',
        format: 'date-time',
        description:
          'Sent back with an answer about a group, so that it reaches no face that came after the list was read. When paging, keep the first page’s.',
      },
      groups: { type: 'array', items: ref('FaceGroup') },
      nextCursor,
      total: { ...count, description: 'Groups on this list, all pages' },
      rare: { ...count, description: 'Nameless groups of one or two faces' },
      waiting: {
        ...count,
        description: 'Photos not looked at yet, or whose faces are not grouped yet',
      },
    },
  },
  GroupFacePage: {
    type: 'object',
    required: ['faces', 'nextCursor'],
    properties: { faces: { type: 'array', items: ref('FaceRef') }, nextCursor },
  },
  PhotoFace: {
    allOf: [
      ref('FaceRef'),
      {
        type: 'object',
        required: ['state', 'person', 'canName', 'canDelete'],
        properties: {
          state: { type: 'string', enum: ['named', 'suggested', 'open'] },
          person: { ...person, description: 'The named or the suggested one' },
          canName: { type: 'boolean', description: 'Name, confirm, refuse or correct it' },
          canDelete: { type: 'boolean', description: 'Take it off the photo, for everybody' },
        },
      },
    ],
  },
  PhotoFaces: {
    type: 'object',
    required: ['status', 'faces'],
    properties: {
      status: {
        type: 'string',
        enum: ['waiting', 'ready', 'failed'],
        description: 'Whether the photo was looked at; faces drawn by hand do not need it',
      },
      faces: { type: 'array', items: ref('PhotoFace') },
    },
  },
  FaceTarget: {
    description: 'Faces by id, or a group as the caller was shown it',
    oneOf: [
      {
        type: 'object',
        required: ['faceIds'],
        properties: {
          faceIds: { type: 'array', minItems: 1, maxItems: MAX_FACES, items: uuid },
        },
      },
      {
        type: 'object',
        required: ['group', 'asOf'],
        properties: {
          group: { type: 'string', description: 'The key of a `FaceGroup`' },
          asOf: {
            type: 'string',
            format: 'date-time',
            description: 'Of the list the group was shown in: later faces are left alone',
          },
          except: {
            type: 'array',
            maxItems: MAX_FACES,
            items: uuid,
            description: 'Faces taken out of the group',
          },
        },
      },
    ],
  },
  RefusedPerson: { type: 'object', required: ['personId'], properties: { personId: uuid } },
  FaceBox: {
    type: 'object',
    description: 'A place on the upright photo, in fractions of its sides',
    required: ['x', 'y', 'w', 'h'],
    properties: {
      x: side,
      y: side,
      w: { ...side, minimum: MIN_SIDE },
      h: { ...side, minimum: MIN_SIDE },
    },
  },
  FaceAnswer: {
    type: 'object',
    required: ['actionId', 'count', 'person'],
    properties: {
      actionId: { ...uuid, description: 'What `undoFaceAction` takes back, for an hour' },
      count: {
        ...{ type: 'integer', minimum: 1 },
        description: 'Faces answered about: those asked for that were still there',
      },
      person: { ...person, description: 'Named, or refused; null after a deletion' },
    },
  },
  RefuseAnswer: {
    allOf: [
      ref('FaceAnswer'),
      {
        type: 'object',
        required: ['key', 'asOf'],
        properties: {
          key: {
            type: 'string',
            nullable: true,
            description: 'The nameless group a refused suggestion became',
          },
          asOf: {
            ...{ type: 'string', format: 'date-time', nullable: true },
            description: 'To be sent with the next answer about that group',
          },
        },
      },
    ],
  },
  MarkedFace: {
    allOf: [
      ref('PhotoFace'),
      { type: 'object', required: ['actionId'], properties: { actionId: uuid } },
    ],
  },
};
