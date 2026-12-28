import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * A folder of downloaded data: what the setting says, else `fallback` at the repository root. A
 * relative setting is read from the root too, as the download scripts do, whatever folder the
 * process was started in.
 */
export function dataDir(setting: string, fallback: string): string {
  return path.resolve(repositoryRoot(), process.env[setting] || fallback);
}

// Walks up from this module, which runs both from src and from an app's dist.
function repositoryRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
    const parent = path.dirname(dir);
    // Installed without the workspace file: the folder the process runs in.
    if (parent === dir) return process.cwd();
    dir = parent;
  }
  return dir;
}
