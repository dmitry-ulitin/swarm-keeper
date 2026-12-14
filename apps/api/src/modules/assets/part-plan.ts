const MiB = 1024 * 1024;

/** Parts of at least 16 MiB: few requests per file, small enough to retry over a weak link. */
export const MIN_PART_SIZE = 16 * MiB;
/** The S3 limit on parts per multipart upload. */
export const MAX_PARTS = 10_000;

/** How a file of `size` bytes is uploaded; one part means a single PUT. */
export function partPlan(size: number): { partSize: number; partCount: number } {
  const partSize = Math.max(MIN_PART_SIZE, Math.ceil(size / MAX_PARTS / MiB) * MiB);
  return { partSize, partCount: Math.max(1, Math.ceil(size / partSize)) };
}
