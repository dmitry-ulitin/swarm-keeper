import type { DocumentDetail } from '../data-access';

type Edits = NonNullable<DocumentDetail['edits']>;

/**
 * How a picture is turned on the screen until its turned copy is there (CSS `transform`), or null.
 * On its side it is made smaller, to stay inside the frame it has.
 */
export function turnedTo(angle: number, edits: Edits | null | undefined): string | null {
  if (angle === 0) return null;
  const { width, height } = edits ?? {};
  const scale = angle % 180 && width && height ? Math.min(width / height, height / width) : 1;
  return `rotate(${angle}deg) scale(${scale})`;
}
