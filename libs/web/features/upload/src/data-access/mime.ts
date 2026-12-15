/**
 * Types for extensions browsers often report with no type (`File.type` empty or generic):
 * HEIC on Windows and Linux, camera RAW, some video containers. The server accepts any
 * image/* or video/*; the worker tells RAW by exiftool's FileType and HEIF by its ftyp box.
 */
const BY_EXTENSION: Record<string, string> = {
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
  mts: 'video/mp2t',
  m2ts: 'video/mp2t',
  mkv: 'video/x-matroska',
  '3gp': 'video/3gpp',
};

const MEDIA = /^(image|video)\//;

/** The type to upload a file with, or null when it is not a photo or video. */
export function mimeFor(file: { name: string; type: string }): string | null {
  const type = file.type.toLowerCase();
  if (MEDIA.test(type)) return type;
  const dot = file.name.lastIndexOf('.');
  return dot < 0 ? null : (BY_EXTENSION[file.name.slice(dot + 1).toLowerCase()] ?? null);
}
