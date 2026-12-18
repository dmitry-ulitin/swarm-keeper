import { stat } from 'node:fs/promises';
import { ExifDateTime, type ExifTool, type Tags } from 'exiftool-vendored';

/** What a file's bytes say about it. */
export interface MediaMeta {
  /** exiftool's name for the format, from the bytes (JPEG, HEIC, DNG, MP4…). */
  fileType: string | null;
  /** Capture time as written in the file, `YYYY-MM-DDTHH:mm:ss[.SSS]`, no zone. */
  takenAtLocal: string | null;
  /** Minutes east of UTC, only when the file states it. */
  takenAtOffset: number | null;
  /** As displayed, after orientation. */
  width: number | null;
  height: number | null;
  durationMs: number | null;
  orientation: number | null;
  cameraMake: string | null;
  cameraModel: string | null;
  lens: string | null;
  latitude: number | null;
  longitude: number | null;
  altitude: number | null;
  raw: Record<string, unknown>;
}

/** What a file with no readable metadata gives: PDFs skip exiftool. */
export function emptyMeta(): MediaMeta {
  return {
    fileType: null,
    takenAtLocal: null,
    takenAtOffset: null,
    width: null,
    height: null,
    durationMs: null,
    orientation: null,
    cameraMake: null,
    cameraModel: null,
    lens: null,
    latitude: null,
    longitude: null,
    altitude: null,
    raw: {},
  };
}

const RAW_TAGS = [
  'Make',
  'Model',
  'LensModel',
  'ISO',
  'FNumber',
  'ExposureTime',
  'FocalLength',
  'Software',
] as const;

const STAMP =
  /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?\s*(Z|[+-]\d{2}:?\d{2})?$/;

interface Stamp {
  local: string;
  offset: number | null;
}

/**
 * Reads the capture time, dimensions, duration, camera and position. Times are taken from the
 * tags' own text: exiftool-vendored would otherwise infer zones (from GPS, from other tags), and
 * an offset is stored only when the file states it.
 */
export async function readMetadata(
  exiftool: ExifTool,
  path: string,
  kind: 'photo' | 'video',
): Promise<MediaMeta> {
  const tags = await exiftool.read(path);
  const orientation = int(tags.Orientation);
  let width = int(tags.ImageWidth);
  let height = int(tags.ImageHeight);
  // Photos turn by EXIF orientation; videos by the track's rotation (a phone held upright).
  const rotation = kind === 'video' ? int(tags.Rotation) : null;
  if (
    (orientation !== null && orientation >= 5 && orientation <= 8) ||
    rotation === 90 ||
    rotation === 270
  ) {
    [width, height] = [height, width];
  }
  const duration = num(tags.Duration);
  return {
    fileType: str(tags.FileType),
    ...captureTime(tags, kind),
    width,
    height,
    durationMs: kind === 'video' && duration !== null ? Math.round(duration * 1000) : null,
    orientation: orientation !== null && orientation >= 1 && orientation <= 8 ? orientation : null,
    cameraMake: str(tags.Make),
    cameraModel: str(tags.Model),
    lens: str(tags.LensModel),
    latitude: num(tags.GPSLatitude),
    longitude: num(tags.GPSLongitude),
    altitude: num(tags.GPSAltitude),
    raw: Object.fromEntries(
      RAW_TAGS.flatMap((tag) => {
        const value = (tags as Record<string, unknown>)[tag];
        return typeof value === 'string' || typeof value === 'number' ? [[tag, value]] : [];
      }),
    ),
  };
}

/** Writes the largest JPEG a RAW file embeds to `dest`; false when it has none. */
export async function extractEmbeddedJpeg(
  exiftool: ExifTool,
  path: string,
  dest: string,
): Promise<boolean> {
  for (const extract of [
    () => exiftool.extractJpgFromRaw(path, dest),
    () => exiftool.extractPreview(path, dest),
  ]) {
    try {
      await extract();
      if ((await stat(dest)).size > 0) {
        return true;
      }
    } catch {
      // No such tag in this file: try the next one.
    }
  }
  return false;
}

function captureTime(
  tags: Tags,
  kind: 'photo' | 'video',
): Pick<MediaMeta, 'takenAtLocal' | 'takenAtOffset'> {
  const candidates: Array<[unknown, unknown]> =
    kind === 'photo'
      ? [
          [tags.SubSecDateTimeOriginal, tags.OffsetTimeOriginal],
          [tags.DateTimeOriginal, tags.OffsetTimeOriginal],
          [tags.SubSecCreateDate, tags.OffsetTimeDigitized],
          [tags.CreateDate, tags.OffsetTimeDigitized],
        ]
      : [
          // QuickTime Keys CreationDate carries its zone; CreateDate is UTC by the QuickTime spec.
          [tags.CreationDate, undefined],
          [tags.DateTimeOriginal, undefined],
        ];
  for (const [value, offsetTag] of candidates) {
    const stamp = parseStamp(value, offsetTag);
    if (stamp) {
      return { takenAtLocal: stamp.local, takenAtOffset: stamp.offset };
    }
  }
  if (kind === 'video') {
    const stamp = parseStamp(tags.CreateDate, undefined);
    if (stamp) {
      return { takenAtLocal: stamp.local, takenAtOffset: stamp.offset ?? 0 };
    }
  }
  return { takenAtLocal: null, takenAtOffset: null };
}

function parseStamp(value: unknown, offsetTag: unknown): Stamp | null {
  const text = value instanceof ExifDateTime ? value.rawValue : value;
  if (typeof text !== 'string') {
    return null;
  }
  const m = STAMP.exec(text.trim());
  if (!m) {
    return null;
  }
  const [, y, mo, d, h, mi, s, frac, zone] = m;
  if (Number(y) === 0 || Number(mo) === 0 || Number(d) === 0) {
    return null;
  }
  const ms = frac ? `.${frac.padEnd(3, '0').slice(0, 3)}` : '';
  const local = `${y}-${mo}-${d}T${h}:${mi}:${s}${ms}`;
  const offsetText = zone ?? (typeof offsetTag === 'string' ? offsetTag.trim() : undefined);
  return { local, offset: parseOffset(offsetText) };
}

function parseOffset(text: string | undefined): number | null {
  if (!text) {
    return null;
  }
  if (text === 'Z') {
    return 0;
  }
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(text);
  if (!m) {
    return null;
  }
  const minutes = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -minutes : minutes;
}

function num(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function int(value: unknown): number | null {
  const n = num(value);
  return n === null ? null : Math.round(n);
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}
