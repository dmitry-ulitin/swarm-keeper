/** Storage keys never contain file names: backend.md, "Storage". */
export function blobKey(familyId: string, blobId: string): string {
  return `families/${familyId}/blobs/${blobId}/original`;
}

/** A derivative of a blob (a preview); always regenerable from the original. */
export function derivativeKey(familyId: string, blobId: string, kind: string): string {
  return `families/${familyId}/blobs/${blobId}/${kind}.webp`;
}
