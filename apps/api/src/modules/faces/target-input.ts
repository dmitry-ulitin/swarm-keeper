import { BadRequestException } from '@nestjs/common';
import { type Box, isUuid } from '../assets/index.js';
import { type GroupKey, readKey } from './group-input.js';

/** Faces one request names, or takes out of a group. */
export const MAX_FACES = 500;
/** The least side of a frame drawn by hand, as a fraction of the photo's. */
export const MIN_SIDE = 0.02;
/** What adding fractions may put beyond the photo's edge. */
const ROUNDING = 1e-6;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * What an answer is about: these faces, or a group as far as its author was shown it: without the
 * faces that came after `asOf`, and without `except`.
 */
export type Target = { faceIds: string[] } | { group: GroupKey; asOf: Date; except: string[] };

const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

function parseIds(value: unknown, field: string, min: number): string[] {
  if (
    !Array.isArray(value) ||
    value.length < min ||
    value.length > MAX_FACES ||
    !value.every((id): id is string => typeof id === 'string' && isUuid(id))
  ) {
    throw invalid(field);
  }
  return [...new Set(value.map((id) => id.toLowerCase()))];
}

/** `{ faceIds }`, or `{ group, asOf, except? }`. */
export function parseTarget(body: unknown): Target {
  const { faceIds, group, asOf, except } = (body ?? {}) as Record<string, unknown>;
  if (group === undefined) return { faceIds: parseIds(faceIds, 'faceIds', 1) };
  const key = typeof group === 'string' ? readKey(group) : null;
  if (key === null || faceIds !== undefined) throw invalid('group');
  const at = typeof asOf === 'string' && TIME.test(asOf) ? new Date(asOf) : null;
  if (at === null || Number.isNaN(at.getTime())) throw invalid('asOf');
  return {
    group: key,
    asOf: at,
    except: except === undefined ? [] : parseIds(except, 'except', 0),
  };
}

/** `{ personId }` of a refusal; a group refused must be the suggestion of that very person. */
export function parseRefused(body: unknown, target: Target): string {
  const { personId } = (body ?? {}) as Record<string, unknown>;
  if (typeof personId !== 'string' || !isUuid(personId)) throw invalid('personId');
  const id = personId.toLowerCase();
  if ('group' in target && !(target.group.suggested && target.group.id === id)) {
    throw invalid('group');
  }
  return id;
}

/** `{ x, y, w, h }` of a frame drawn by hand: inside the photo, neither side under 2% of it. */
export function parseBox(body: unknown): Box {
  const b = (body ?? {}) as Record<string, unknown>;
  const number = (field: string, min: number): number => {
    const value = b[field];
    if (typeof value !== 'number' || !(value >= min && value <= 1 + ROUNDING)) {
      throw invalid(field);
    }
    return value;
  };
  const [x, y] = [number('x', 0), number('y', 0)];
  const [w, h] = [number('w', MIN_SIDE), number('h', MIN_SIDE)];
  if (x + w > 1 + ROUNDING) throw invalid('w');
  if (y + h > 1 + ROUNDING) throw invalid('h');
  return { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
}
