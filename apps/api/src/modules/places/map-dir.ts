import { dataDir } from '../assets/index.js';

/**
 * `MAP_DIR`, else `.map` at the repository root: the map (`world.pmtiles`) and the names of places
 * (`places/`) that `pnpm map:fetch` puts there.
 */
export function mapDir(): string {
  return dataDir('MAP_DIR', '.map');
}
