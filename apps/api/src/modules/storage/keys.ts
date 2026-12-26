/** Storage keys never contain file names: backend.md, "Storage". */
export function blobKey(familyId: string, blobId: string): string {
  return `families/${familyId}/blobs/${blobId}/original`;
}

/** A derivative of a blob (a preview); always regenerable from the original. */
export function derivativeKey(familyId: string, blobId: string, kind: string): string {
  return `families/${familyId}/blobs/${blobId}/${kind}.webp`;
}

/** The picture of one face: `id` names one made for a blob's found face, or a drawn face. */
export function faceKey(familyId: string, id: string): string {
  return `families/${familyId}/faces/${id}.webp`;
}

/** The 720p MP4 rendition of a video blob; regenerable like the previews. */
export function videoKey(familyId: string, blobId: string): string {
  return `families/${familyId}/blobs/${blobId}/video_720.mp4`;
}
