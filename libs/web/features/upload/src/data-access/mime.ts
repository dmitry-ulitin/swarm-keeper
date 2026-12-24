/**
 * Types by extension, for files without one (`File.type` empty or generic): anything out of a
 * ZIP, and what browsers often don't know: HEIC on Windows and Linux, camera RAW, some video
 * containers. The server accepts any image/* or video/*; the worker tells RAW by exiftool's
 * FileType and HEIF by its ftyp box.
 */
const BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  dng: 'image/x-adobe-dng',
  cr2: 'image/x-cr2',
  cr3: 'image/x-cr3',
  nef: 'image/x-nef',
  arw: 'image/x-arw',
  raf: 'image/x-raf',
  orf: 'image/x-orf',
  rw2: 'image/x-rw2',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  webm: 'video/webm',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  wmv: 'video/x-ms-wmv',
  mts: 'video/mp2t',
  m2ts: 'video/mp2t',
  mkv: 'video/x-matroska',
  '3gp': 'video/3gpp',
};

const MEDIA = /^(image|video)\//;
/** PDFs always go up as documents, from any upload. */
export const PDF_MIME = 'application/pdf';

/**
 * The type to upload a file with, or null when it can't go: photos, videos and PDFs, or for
 * documents PDFs and images (a video is never a document).
 */
export function mimeFor(file: { name: string; type: string }, kind?: 'document'): string | null {
  const type = file.type.toLowerCase();
  const dot = file.name.lastIndexOf('.');
  const ext = dot < 0 ? '' : file.name.slice(dot + 1).toLowerCase();
  const mime =
    MEDIA.test(type) || type === PDF_MIME ? type : ext === 'pdf' ? PDF_MIME : BY_EXTENSION[ext];
  if (!mime) return null;
  if (kind === 'document') return mime.startsWith('video/') ? null : mime;
  return mime;
}
