import type { SchemaObject } from '@nestjs/swagger';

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
};
