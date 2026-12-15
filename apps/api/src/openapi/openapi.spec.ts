import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { type INestApplication, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryModule, DiscoveryService, MetadataScanner } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { OpenAPIObject } from '@nestjs/swagger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp } from '../configure-app.js';
import { API_PREFIX } from '../index.js';
import { buildOpenApi, serializeOpenApi } from './openapi.js';

/** The committed document (apps/api/openapi.json). */
const OPENAPI_FILE = new URL('../../openapi.json', import.meta.url);

/** `(method, path)` of every controller route, with `:id` written as `{id}`. */
function controllerRoutes(app: INestApplication): string[] {
  const scanner = new MetadataScanner();
  const out: string[] = [];
  for (const wrapper of app.get(DiscoveryService).getControllers()) {
    const instance = wrapper.instance as object;
    const base = String(Reflect.getMetadata(PATH_METADATA, wrapper.metatype as object) ?? '');
    const proto = Object.getPrototypeOf(instance) as Record<string, unknown>;
    for (const name of scanner.getAllMethodNames(proto)) {
      const handler = proto[name] as object;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
      if (path === undefined) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number]!;
      const full = ['', API_PREFIX, base, path]
        .join('/')
        .replace(/\/+/g, '/')
        .replace(/\/$/, '')
        .replace(/:(\w+)/g, '{$1}');
      out.push(`${method.toLowerCase()} ${full}`);
    }
  }
  return out.sort();
}

/** Every `$ref` anywhere in the document. */
function refs(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => refs(v, out));
  else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (key === '$ref' && typeof v === 'string') out.push(v);
      else refs(v, out);
    }
  }
  return out;
}

describe('OpenAPI document', () => {
  let app: INestApplication;
  let doc: OpenAPIObject;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, DiscoveryModule],
    }).compile();
    app = configureApp(moduleRef.createNestApplication({ bodyParser: false, logger: false }));
    await app.init();
    doc = buildOpenApi(app);
  });
  afterAll(() => app.close());

  it('documents every /api/v1 controller route with an operation id', () => {
    const routes = controllerRoutes(app);
    expect(routes).toContain('get /api/v1/timeline');
    const documented = Object.entries(doc.paths).flatMap(([path, item]) =>
      Object.entries(item as Record<string, { operationId?: string }>)
        .filter(([, op]) => op && typeof op === 'object' && 'operationId' in op)
        .map(([method]) => `${method} ${path}`),
    );
    expect(documented.sort()).toEqual(routes);
    const ids = Object.values(doc.paths).flatMap((item) =>
      Object.values(item as Record<string, { operationId?: string }>).map((op) => op.operationId),
    );
    expect(ids.every((id) => typeof id === 'string' && /^[a-z][A-Za-z]+$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('documents errors as ApiError and resolves every reference', () => {
    const schemas = doc.components?.schemas ?? {};
    expect(schemas['ApiError']).toMatchObject({ required: ['code', 'params'] });
    const timeline = doc.paths['/api/v1/timeline']!.get!;
    expect(timeline.operationId).toBe('getTimeline');
    expect(refs(timeline.responses['400'])).toEqual(['#/components/schemas/ApiError']);
    for (const ref of refs(doc)) {
      expect(schemas[ref.replace('#/components/schemas/', '')], ref).toBeDefined();
    }
  });

  it('is what is committed', () => {
    expect(readFileSync(OPENAPI_FILE, 'utf8')).toBe(serializeOpenApi(doc));
  });
});
