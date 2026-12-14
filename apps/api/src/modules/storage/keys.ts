/** Storage keys never contain file names: backend.md, "Storage". */
export function blobKey(familyId: string, blobId: string): string {
  return `families/${familyId}/blobs/${blobId}/original`;
}
