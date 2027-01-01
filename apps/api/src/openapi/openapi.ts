import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  type OpenAPIObject,
  type SchemaObject,
  SwaggerModule,
} from '@nestjs/swagger';
import { ALBUMS_SCHEMAS } from '../modules/albums/index.js';
import { EXPORTS_SCHEMAS } from '../modules/exports/index.js';
import { ASSETS_SCHEMAS } from '../modules/assets/index.js';
import { DOCUMENTS_SCHEMAS } from '../modules/documents/index.js';
import { FACES_SCHEMAS } from '../modules/faces/index.js';
import { IDENTITY_SCHEMAS } from '../modules/identity/index.js';
import { LINKS_SCHEMAS } from '../modules/links/index.js';
import { PEOPLE_SCHEMAS } from '../modules/people/index.js';
import { PLACES_SCHEMAS } from '../modules/places/index.js';
import { TAGS_SCHEMAS } from '../modules/tags/index.js';

/** The error body of every `/api/v1` route: a code with params, never text. */
const API_ERROR: SchemaObject = {
  type: 'object',
  required: ['code', 'params'],
  properties: {
    code: { type: 'string', example: 'INVALID_REQUEST' },
    params: { type: 'object', additionalProperties: true },
  },
};

/**
 * The API contract for the web and native clients, from the controllers' decorators.
 * Better Auth's `/api/auth/*` is not part of it.
 */
export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Swarm Keeper API')
    .setVersion('1')
    .addCookieAuth('better-auth.session_token', { type: 'apiKey', in: 'cookie' }, 'cookie')
    .addBearerAuth({ type: 'http', scheme: 'bearer' }, 'bearer')
    .addSecurityRequirements('cookie')
    .addSecurityRequirements('bearer')
    .build();
  const doc = SwaggerModule.createDocument(app, config, {
    operationIdFactory: (_controller, method) => method,
  });
  doc.components = {
    ...doc.components,
    schemas: {
      ...doc.components?.schemas,
      ApiError: API_ERROR,
      ...IDENTITY_SCHEMAS,
      ...ASSETS_SCHEMAS,
      ...ALBUMS_SCHEMAS,
      ...LINKS_SCHEMAS,
      ...EXPORTS_SCHEMAS,
      ...DOCUMENTS_SCHEMAS,
      ...TAGS_SCHEMAS,
      ...PEOPLE_SCHEMAS,
      ...FACES_SCHEMAS,
      ...PLACES_SCHEMAS,
    },
  };
  return doc;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** Stable text of the document: keys sorted, two-space indent, trailing newline. */
export function serializeOpenApi(doc: OpenAPIObject): string {
  return `${JSON.stringify(sortKeys(doc), null, 2)}\n`;
}
