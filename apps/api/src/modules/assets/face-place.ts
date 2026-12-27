/** Where a face is, in fractions of the upright picture (the engine also uses it in pixels). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Faces of one photo that overlap this much are the same face. */
export const SAME_FACE = 0.5;

/** Intersection over union. */
export function overlap(a: Box, b: Box): number {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const common = w * h;
  return common === 0 ? 0 : common / (a.w * a.h + b.w * b.h - common);
}
