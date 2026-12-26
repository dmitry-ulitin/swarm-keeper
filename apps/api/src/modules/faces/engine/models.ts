import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FACE_MODEL = 'buffalo_l';
/** The files of `FACE_MODEL` that `pnpm models:fetch` puts into `modelsDir()`. */
export const DETECTOR_FILE = 'det_10g.onnx';
export const RECOGNIZER_FILE = 'w600k_r50.onnx';

/**
 * `FACE_MODELS_DIR`, else `.models` at the repository root. A relative setting is read from the
 * root too, as the download script does, whatever folder the process was started in.
 */
export function modelsDir(): string {
  return path.resolve(repositoryRoot(), process.env['FACE_MODELS_DIR'] || '.models');
}

export function hasModels(): boolean {
  const dir = modelsDir();
  return [DETECTOR_FILE, RECOGNIZER_FILE].every((file) => existsSync(path.join(dir, file)));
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
