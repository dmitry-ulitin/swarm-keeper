export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Point = readonly [number, number];

/** Where the recognizer expects the eyes, the nose and the corners of the mouth, in 112×112 px. */
const TEMPLATE: readonly Point[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/** Intersection over union. */
export function overlap(a: Box, b: Box): number {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const common = w * h;
  return common === 0 ? 0 : common / (a.w * a.h + b.w * b.h - common);
}

/** The best of each pile: a face that overlaps a better one by more than `max` is dropped. */
export function thin<T extends { box: Box; score: number }>(found: T[], max = 0.4): T[] {
  const kept: T[] = [];
  for (const one of [...found].sort((a, b) => b.score - a.score)) {
    if (kept.every((better) => overlap(one.box, better.box) <= max)) kept.push(one);
  }
  return kept;
}

/**
 * The turn, scale and shift (no mirroring) that bring the five points of a face closest to the
 * template, by least squares: `x' = a·x − b·y + tx`, `y' = b·x + a·y + ty`.
 */
export function alignment(eyesNoseMouth: readonly Point[]): {
  a: number;
  b: number;
  tx: number;
  ty: number;
} {
  const from = centre(eyesNoseMouth);
  const to = centre(TEMPLATE);
  let a = 0;
  let b = 0;
  let spread = 0;
  eyesNoseMouth.forEach(([px, py], i) => {
    const x = px - from[0];
    const y = py - from[1];
    const u = TEMPLATE[i][0] - to[0];
    const v = TEMPLATE[i][1] - to[1];
    a += x * u + y * v;
    b += x * v - y * u;
    spread += x * x + y * y;
  });
  a /= spread;
  b /= spread;
  return { a, b, tx: to[0] - a * from[0] + b * from[1], ty: to[1] - b * from[0] - a * from[1] };
}

function centre(points: readonly Point[]): Point {
  const sum = points.reduce(([x, y], [px, py]) => [x + px, y + py], [0, 0]);
  return [sum[0] / points.length, sum[1] / points.length];
}
