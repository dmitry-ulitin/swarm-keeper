import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Lints a hypothetical import placed in a real file, so Sheriff applies the repo's rules.
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const eslint = new ESLint({ cwd: repoRoot });

async function sheriffErrors(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId?.startsWith('@sheriff-arch/sheriff/'))
    .map((m) => m.message);
}

describe('module boundaries', () => {
  const forbidden: [string, string, string][] = [
    ['web app → api', 'apps/web/src/app/app.config.ts', "export * from '@swarm-keeper/api';"],
    ['worker → web', 'apps/worker/src/worker.module.ts', "export * from '@swarm-keeper/web-core';"],
    ['api → web', 'apps/api/src/app.module.ts', "export * from '@swarm-keeper/web-core';"],
    [
      'web app → feature internals',
      'apps/web/src/app/app.config.ts',
      "export * from '../../../../libs/web/features/gallery/src/data-access/index';",
    ],
    [
      'feature → another feature',
      'libs/web/features/documents/src/feature/index.ts',
      "export * from '@swarm-keeper/feature-gallery';",
    ],
    [
      'auth feature → another feature',
      'libs/web/features/auth/src/feature/index.ts',
      "export * from '@swarm-keeper/feature-settings';",
    ],
    [
      'settings feature → another feature',
      'libs/web/features/settings/src/feature/index.ts',
      "export * from '@swarm-keeper/feature-auth';",
    ],
    [
      'family feature → another feature',
      'libs/web/features/family/src/feature/index.ts',
      "export * from '@swarm-keeper/feature-settings';",
    ],
    [
      'auth feature ui → web-core',
      'libs/web/features/auth/src/ui/index.ts',
      "export * from '@swarm-keeper/web-core';",
    ],
    [
      'api module → internals of another module',
      'apps/api/src/modules/identity/identity.module.ts',
      "export * from '../assets/assets.module.js';",
    ],
    [
      'feature ui → its data-access',
      'libs/web/features/gallery/src/ui/index.ts',
      "export * from '../data-access/index';",
    ],
    [
      'shared → web',
      'libs/shared/permissions/src/index.ts',
      "export * from '@swarm-keeper/web-core';",
    ],
    [
      'web app → web-ui internals',
      'apps/web/src/app/app.config.ts',
      "export * from '../../../../libs/web/ui/src/dates/locale-date';",
    ],
    [
      'web-ui icons → web-core',
      'libs/web/ui/src/icons/index.ts',
      "export * from '@swarm-keeper/web-core';",
    ],
    [
      'database → an api module',
      'apps/api/src/database/create-database.ts',
      "export * from '../modules/assets/index.js';",
    ],
    [
      'api module → database internals',
      'apps/api/src/modules/identity/identity.module.ts',
      "export * from '../../database/create-database.js';",
    ],
  ];

  it.each(forbidden)('rejects %s', async (_name, file, code) => {
    expect(await sheriffErrors(file, code)).not.toEqual([]);
  });

  const allowed: [string, string, string][] = [
    [
      'web app → web-core',
      'apps/web/src/app/app.config.ts',
      "export * from '@swarm-keeper/web-core';",
    ],
    [
      'web app → feature public API',
      'apps/web/src/app/app.config.ts',
      "export * from '@swarm-keeper/feature-gallery';",
    ],
    [
      // Only the icons at start-up: the web-ui barrel would bring Material's date and
      // snack-bar code into the first download.
      'web app → web-ui icons entry',
      'apps/web/src/app/app.config.ts',
      "export * from '@swarm-keeper/web-ui/icons';",
    ],
    ['worker → api', 'apps/worker/src/worker.module.ts', "export * from '@swarm-keeper/api';"],
    [
      'feature page → its data-access',
      'libs/web/features/gallery/src/feature/index.ts',
      "export * from '../data-access/index';",
    ],
    [
      'api module → another module barrel',
      'apps/api/src/modules/identity/identity.module.ts',
      "export * from '../assets/index.js';",
    ],
    [
      'api module → database barrel',
      'apps/api/src/modules/identity/identity.module.ts',
      "export * from '../../database/index.js';",
    ],
  ];

  it.each(allowed)('allows %s', async (_name, file, code) => {
    expect(await sheriffErrors(file, code)).toEqual([]);
  });
});
