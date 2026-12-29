import { existsSync } from 'node:fs';
import path from 'node:path';
import { dataDir } from '../../assets/index.js';

/** The files of `FACE_MODEL` that `pnpm models:fetch` puts into `modelsDir()`. */
export const DETECTOR_FILE = 'det_10g.onnx';
export const RECOGNIZER_FILE = 'w600k_r50.onnx';

/** `FACE_MODELS_DIR`, else `.models` at the repository root. */
export function modelsDir(): string {
  return dataDir('FACE_MODELS_DIR', '.models');
}

export function hasModels(): boolean {
  const dir = modelsDir();
  return [DETECTOR_FILE, RECOGNIZER_FILE].every((file) => existsSync(path.join(dir, file)));
}
