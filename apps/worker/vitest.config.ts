import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
// The API's helpers, not its barrel: the config bundler cannot parse Nest decorators.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import {
  databaseOwnerUrl,
  databaseUrl,
  testDatabaseUrl,
} from '../api/src/database/database-url.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */

// SWC emits the decorator metadata Nest's DI needs; esbuild does not.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: { tsconfigPaths: true },
  test: {
    include: ['src/**/*.spec.ts'],
    // The worker boots pg-boss, which needs the migrated schema: use the API's test database,
    // recreated and migrated by the API's global setup (as the owner); connect as the app role.
    env: {
      DATABASE_URL: testDatabaseUrl(databaseUrl()),
      DATABASE_OWNER_URL: testDatabaseUrl(databaseOwnerUrl()),
    },
    globalSetup: ['../api/test/global-setup.ts'],
  },
});
