import { join } from 'node:path';
import { type Rendered, renderDerivatives } from './derivatives.js';
import { extractPoster } from './video.js';

/**
 * A video's previews: one upright frame (see `extractPoster`), rendered like a photo. Works in
 * `dir`, a temporary directory the caller removes.
 */
export async function renderPoster(
  video: string,
  durationMs: number | null,
  dir: string,
): Promise<Rendered> {
  const frame = join(dir, 'poster.png');
  await extractPoster(video, frame, durationMs);
  return renderDerivatives({ path: frame });
}
