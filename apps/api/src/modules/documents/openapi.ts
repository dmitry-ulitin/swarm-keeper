import type { SchemaObject } from '@nestjs/swagger';
import { ref, PICTURE_VERSION } from '../assets/index.js';

const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const PERSON_REF: SchemaObject = {
  type: 'object',
  required: ['id', 'name'],
  properties: { id: uuid, name: { type: 'string' } },
};

/** Schemas of the documents routes, merged into the document's components. */
export const DOCUMENTS_SCHEMAS: Record<string, SchemaObject> = {
  DocumentSummary: {
    type: 'object',
    required: [
      'id',
      'title',
      'date',
      'tags',
      'people',
      'visibility',
      'mine',
      'status',
      'pageCount',
      'mime',
      'createdAt',
      'pictureVersion',
      'pdf',
    ],
    properties: {
      id: uuid,
      title: { type: 'string' },
      date: {
        type: 'string',
        format: 'date',
        nullable: true,
        description: 'The date on the paper',
      },
      tags: { type: 'array', items: { type: 'string' }, description: 'By name, any case' },
      people: { type: 'array', items: PERSON_REF },
      visibility: { type: 'string', enum: ['private', 'family'] },
      mine: { type: 'boolean', description: 'The caller owns it' },
      status: { type: 'string', enum: ['processing', 'ready', 'failed'] },
      pageCount: {
        type: 'integer',
        nullable: true,
        description: 'PDFs only, and those made of pages',
      },
      mime: { type: 'string' },
      createdAt: { type: 'string', format: 'date-time' },
      pictureVersion: { type: 'integer', description: PICTURE_VERSION },
      pdf: {
        type: 'string',
        enum: ['making', 'ready', 'failed'],
        nullable: true,
        description: 'Whether the PDF of a document made of pages is there; null for others',
      },
      match: {
        ...ref('DocumentMatch'),
        description:
          'Where the search words were found in the text: searches only, text matches only',
      },
    },
  },
  DocumentText: {
    type: 'object',
    description: 'Whether the text was read for search',
    required: ['status', 'pagesRead', 'pagesWithText'],
    properties: {
      status: {
        type: 'string',
        enum: ['pending', 'ready', 'failed'],
        nullable: true,
        description: 'null: not asked for yet, or the file could not be processed',
      },
      pagesRead: { type: 'integer', nullable: true, description: 'Pages read (at most 100)' },
      pagesWithText: { type: 'integer', nullable: true, description: 'Pages read that hold text' },
    },
  },
  DocumentMatch: {
    type: 'object',
    required: ['page', 'morePages', 'text', 'highlights'],
    properties: {
      page: { type: 'integer', description: 'The best page, from 1 (1 for an image)' },
      morePages: { type: 'integer', description: 'Other pages where a search word is found' },
      text: { type: 'string', description: 'A fragment of that page, plain text' },
      highlights: {
        type: 'array',
        description: 'Matched words in `text`: [start, end) in UTF-16 code units',
        items: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
      },
    },
  },
  Document: {
    allOf: [
      ref('DocumentSummary'),
      {
        type: 'object',
        required: [
          'text',
          'originalName',
          'size',
          'canEdit',
          'canChangeVisibility',
          'canDelete',
          'canMoveToPhotos',
          'edits',
          'pages',
          'canArrange',
        ],
        properties: {
          text: ref('DocumentText'),
          originalName: { type: 'string' },
          size: {
            type: 'integer',
            description: 'Of the pages together, until their first PDF is made',
          },
          canEdit: { type: 'boolean', description: 'Title, date, tags and people' },
          canChangeVisibility: { type: 'boolean' },
          canDelete: { type: 'boolean' },
          canMoveToPhotos: { type: 'boolean', description: 'The owner’s image documents' },
          edits: {
            allOf: [ref('Edits')],
            nullable: true,
            description: 'How its picture is turned; null for a PDF',
          },
          pages: {
            type: 'array',
            nullable: true,
            items: ref('DocumentPageItem'),
            description: 'The pictures it is made of, in order; null for a document of one file',
          },
          canArrange: {
            type: 'boolean',
            description: 'Its owner may add pages; also move and take them out, if it has any',
          },
        },
      },
    ],
  },
  DocumentPageItem: {
    type: 'object',
    required: ['id', 'number', 'originalName', 'size', 'pictureVersion', 'edits'],
    properties: {
      id: { ...uuid, description: 'Its picture and file: /assets/{id}/…' },
      number: { type: 'integer', minimum: 1 },
      originalName: { type: 'string' },
      size: { type: 'integer' },
      pictureVersion: { type: 'integer', description: PICTURE_VERSION },
      edits: ref('Edits'),
    },
  },
  JoinInput: {
    type: 'object',
    required: ['assetIds'],
    properties: { assetIds: { type: 'array', minItems: 2, maxItems: 100, items: uuid } },
  },
  AddPagesInput: {
    type: 'object',
    required: ['assetIds'],
    properties: {
      assetIds: { type: 'array', minItems: 1, maxItems: 100, items: uuid },
      at: {
        type: 'integer',
        minimum: 1,
        description: 'The number the first of them gets; after the last page when left out',
      },
    },
  },
  PageOrderInput: {
    type: 'object',
    required: ['assetIds'],
    properties: { assetIds: { type: 'array', minItems: 2, maxItems: 100, items: uuid } },
  },
  SplitResult: {
    type: 'object',
    required: ['assetIds'],
    properties: {
      assetIds: { type: 'array', items: uuid, description: 'The pictures, in their order' },
    },
  },
  DocumentPage: {
    type: 'object',
    required: ['items', 'nextCursor'],
    properties: {
      items: { type: 'array', items: ref('DocumentSummary') },
      nextCursor: { type: 'string', nullable: true },
    },
  },
  DocumentPatch: {
    type: 'object',
    minProperties: 1,
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 300 },
      date: { type: 'string', format: 'date', nullable: true },
      tagNames: {
        type: 'array',
        maxItems: 20,
        items: { type: 'string', minLength: 1, maxLength: 100 },
        description: 'Replaces the tags; unknown names are created',
      },
      personIds: { type: 'array', maxItems: 20, items: uuid, description: 'Replaces the people' },
    },
  },
  DocumentTagList: {
    type: 'object',
    required: ['tags'],
    properties: {
      tags: {
        type: 'array',
        items: {
          type: 'object',
          required: ['name', 'count'],
          properties: { name: { type: 'string' }, count: { type: 'integer' } },
        },
      },
    },
  },
  TagRenameResult: {
    type: 'object',
    required: ['name', 'count'],
    properties: {
      name: { type: 'string' },
      count: { type: 'integer', description: 'Documents changed' },
    },
  },
};
