/**
 * Comparing faces by cosine similarity: which are one person. No database, no Nest.
 * Measured on NASA photos: one person across 11 years ≥ 0.57, different people ≤ 0.34.
 */

/** A face at least this alike a person's average is suggested to be them. */
export const SUGGEST_AT = 0.45;
/** Faces at least this alike come together without a name: rather two groups than a mixed one. */
export const GROUP_AT = 0.5;
/** Averages kept per person and layer: a baby and a schoolboy are apart. */
export const MAX_PROTOTYPES = 30;

/** Numbers in a vector. */
const LENGTH = 512;

export interface Average {
  /** Of unit length. */
  vector: Float32Array;
  /** How many faces it is made of. */
  size: number;
}

/** The average of vectors, of unit length. */
export function average(vectors: readonly Float32Array[]): Average {
  const sum = new Float32Array(LENGTH);
  for (const vector of vectors) {
    for (let i = 0; i < LENGTH; i++) sum[i] += vector[i];
  }
  return { vector: toUnit(sum), size: vectors.length };
}

/**
 * Averages kept in one array; `layer` null is the family's, otherwise the owner whose private
 * photos made it. One id may have several averages (a person's); only an id with one is joined.
 */
export class Averages {
  private vectors = new Float32Array(64 * LENGTH);
  private readonly entries: { id: string; layer: string | null; size: number }[] = [];
  private readonly index = new Map<string, number>();

  add(id: string, layer: string | null, vector: Float32Array, size: number): void {
    const at = this.entries.length;
    if ((at + 1) * LENGTH > this.vectors.length) {
      const larger = new Float32Array(this.vectors.length * 2);
      larger.set(this.vectors);
      this.vectors = larger;
    }
    this.vectors.set(vector, at * LENGTH);
    this.entries.push({ id, layer, size });
    this.index.set(id, at);
  }

  /** The average takes one more in. */
  join(id: string, vector: Float32Array): void {
    const at = this.index.get(id)!;
    const entry = this.entries[at];
    const mean = this.at(at);
    for (let i = 0; i < LENGTH; i++) mean[i] = mean[i] * entry.size + vector[i];
    toUnit(mean);
    entry.size += 1;
  }

  of(id: string): Average | null {
    const at = this.index.get(id);
    return at === undefined ? null : { vector: this.at(at).slice(), size: this.entries[at].size };
  }

  /**
   * The most alike average that `layer` may be compared with, except those of `not`: an owner's
   * layer sees the family's and its own, the family's layer sees only itself.
   */
  nearest(
    vector: Float32Array,
    layer: string | null,
    not?: ReadonlySet<string>,
  ): { id: string; similarity: number } | null {
    let id: string | null = null;
    let similarity = -Infinity;
    for (let at = 0; at < this.entries.length; at++) {
      const entry = this.entries[at];
      if ((entry.layer !== null && entry.layer !== layer) || not?.has(entry.id)) continue;
      const by = this.dot(at * LENGTH, vector);
      if (by > similarity) {
        id = entry.id;
        similarity = by;
      }
    }
    return id === null ? null : { id, similarity };
  }

  private at(at: number): Float32Array {
    return this.vectors.subarray(at * LENGTH, (at + 1) * LENGTH);
  }

  /** By fours: several times faster, and this is where a run spends its time. */
  private dot(from: number, vector: Float32Array): number {
    const { vectors } = this;
    let [a, b, c, d] = [0, 0, 0, 0];
    for (let i = 0; i < LENGTH; i += 4) {
      a += vectors[from + i] * vector[i];
      b += vectors[from + i + 1] * vector[i + 1];
      c += vectors[from + i + 2] * vector[i + 2];
      d += vectors[from + i + 3] * vector[i + 3];
    }
    return a + b + c + d;
  }
}

/** The averages one person's faces make, greedily at `GROUP_AT`; the largest first, 30 at most. */
export function clusters(vectors: Float32Array[]): Average[] {
  const made = new Averages();
  let count = 0;
  for (const vector of vectors) {
    const nearest = made.nearest(vector, null);
    if (nearest && nearest.similarity >= GROUP_AT) {
      made.join(nearest.id, vector);
    } else {
      made.add(`${count++}`, null, vector, 1);
    }
  }
  return Array.from({ length: count }, (_, i) => made.of(`${i}`)!)
    .sort((a, b) => b.size - a.size)
    .slice(0, MAX_PROTOTYPES);
}

/** Makes `vector` of unit length, in place. */
function toUnit(vector: Float32Array): Float32Array {
  let square = 0;
  for (const value of vector) square += value * value;
  const length = Math.sqrt(square);
  for (let i = 0; i < vector.length; i++) vector[i] /= length;
  return vector;
}
