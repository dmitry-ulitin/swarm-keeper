import type { SchemaObject } from '@nestjs/swagger';

const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const name: SchemaObject = { type: 'string' };
const NAMES: SchemaObject = {
  type: 'array',
  maxItems: 20,
  items: { type: 'string', minLength: 1, maxLength: 100 },
};
const LINKS: SchemaObject = {
  type: 'array',
  items: {
    type: 'object',
    required: ['name', 'ids'],
    properties: { name, ids: { type: 'array', items: uuid } },
  },
};
const photos: SchemaObject = { type: 'integer', description: 'Photos and videos' };
const documents: SchemaObject = { type: 'integer' };

/** Schemas of the tags routes, merged into the document's components. */
export const TAGS_SCHEMAS: Record<string, SchemaObject> = {
  TagChangeInput: {
    type: 'object',
    required: ['ids'],
    description: 'At least one name, and none in both lists',
    properties: {
      ids: { type: 'array', minItems: 1, maxItems: 500, items: uuid },
      add: { ...NAMES, description: 'A tag already there keeps its spelling' },
      remove: { ...NAMES, description: 'In any case' },
    },
  },
  TagChangeResult: {
    type: 'object',
    required: ['added', 'removed'],
    properties: {
      added: { ...LINKS, description: 'The tags that were not there, and on which photos' },
      removed: { ...LINKS, description: 'The tags taken off, each spelling apart' },
    },
  },
  TagCounts: {
    type: 'object',
    required: ['tags'],
    properties: {
      tags: {
        type: 'array',
        description: 'Most used first',
        items: {
          type: 'object',
          required: ['name', 'count'],
          properties: { name, count: { type: 'integer' } },
        },
      },
    },
  },
  TagList: {
    type: 'object',
    required: ['tags'],
    properties: {
      tags: {
        type: 'array',
        description: 'Most used first',
        items: {
          type: 'object',
          required: ['name', 'photos', 'documents'],
          properties: { name, photos, documents },
        },
      },
    },
  },
  TagRename: {
    type: 'object',
    required: ['from', 'to'],
    properties: {
      from: { type: 'string', minLength: 1, maxLength: 100, description: 'Any case' },
      to: { type: 'string', minLength: 1, maxLength: 100 },
    },
  },
  TagsRenameResult: {
    type: 'object',
    required: ['name', 'photos', 'documents'],
    properties: { name, photos, documents },
  },
};
