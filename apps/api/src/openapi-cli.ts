import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { configureApp } from './configure-app.js';
import { buildOpenApi, serializeOpenApi } from './openapi/openapi.js';

/** Writes openapi.json (in the current folder, apps/api under `pnpm openapi`) from the controllers. */
const file = resolve(process.argv[2] ?? 'openapi.json');
const app = configureApp(
  await NestFactory.create(AppModule, { bodyParser: false, logger: ['error'], preview: true }),
);
writeFileSync(file, serializeOpenApi(buildOpenApi(app)));
await app.close();
console.log(`wrote ${file}`);
