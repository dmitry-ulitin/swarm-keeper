import { MAX_IDS, invalid, parseIds, parseText } from '../assets/index.js';
import type { Spot } from './towns.js';

/** Photos that get one place, or lose the one given by hand (null). */
export interface PlaceChange {
  ids: string[];
  place: Spot | null;
}

const MAX_NAME = 100;
const NUMBER = /^-?\d{1,3}(\.\d{1,20})?$/;
const LIMITS = { latitude: 90, longitude: 180 } as const;

export const parseTownName = (q: unknown): string => parseText(q, MAX_NAME, 'q');

/** A point of the map from a query. */
export function parsePoint(query: { latitude?: unknown; longitude?: unknown }): Spot {
  const read = (field: keyof typeof LIMITS) => {
    const value = query[field];
    if (typeof value !== 'string' || !NUMBER.test(value)) throw invalid(field);
    const degrees = Number(value);
    if (Math.abs(degrees) > LIMITS[field]) throw invalid(field);
    return degrees;
  };
  return { latitude: read('latitude'), longitude: read('longitude') };
}

/** As with the coordinates in files, exactly 0, 0 is no place. */
function parsePlace(value: unknown): Spot | null {
  if (value === null) return null;
  const { latitude, longitude } = (value ?? {}) as { latitude?: unknown; longitude?: unknown };
  const fits = (degrees: unknown, limit: number): degrees is number =>
    typeof degrees === 'number' && Math.abs(degrees) <= limit;
  if (!fits(latitude, LIMITS.latitude) || !fits(longitude, LIMITS.longitude)) {
    throw invalid('place');
  }
  if (latitude === 0 && longitude === 0) throw invalid('place');
  return { latitude, longitude };
}

/** `{ changes: [{ ids, place }], onlyMissing? }`: up to 500 photos in all, each once. */
export function parsePlaceChanges(body: unknown): {
  changes: PlaceChange[];
  onlyMissing: boolean;
} {
  const sent = (body ?? {}) as { changes?: unknown; onlyMissing?: unknown };
  if (!Array.isArray(sent.changes) || sent.changes.length === 0) throw invalid('changes');
  if (sent.changes.length > MAX_IDS) throw invalid('changes');
  const { onlyMissing = false } = sent;
  if (typeof onlyMissing !== 'boolean') throw invalid('onlyMissing');
  const changes = sent.changes.map((change: unknown) => ({
    ids: parseIds(change),
    place: parsePlace((change as { place?: unknown }).place),
  }));
  const ids = changes.flatMap((change) => change.ids);
  if (ids.length > MAX_IDS || new Set(ids).size < ids.length) throw invalid('ids');
  return { changes, onlyMissing };
}
