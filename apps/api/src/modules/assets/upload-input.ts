import {
  BadRequestException,
  HttpException,
  HttpStatus,
  UnsupportedMediaTypeException,
} from '@nestjs/common';

export interface UploadInput {
  size: number;
  mime: string;
  /** Lowercase hex, as the client claims it; the worker checks it against the bytes. */
  sha256: string;
  originalName: string;
  /** The file's own modification date: the fallback for files with no capture time. */
  fileModifiedAt?: Date;
}

const SHA256 = /^[0-9a-f]{64}$/;
/** Photos and videos; documents arrive with archive step A8. */
const MEDIA = /^(image|video)\/[a-z0-9][a-z0-9.+-]*$/;
/** Rasterising user SVG is attack surface, and an SVG is not a photo. */
const REFUSED = new Set(['image/svg+xml']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
/** Clocks drift; a date further ahead than this is wrong, not early. */
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

function invalid(field: string): never {
  throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });
}

export function parseUploadInput(body: unknown, maxBytes: number): UploadInput {
  if (!body || typeof body !== 'object') {
    invalid('body');
  }
  const { size, mime, sha256, originalName, fileModifiedAt } = body as Record<string, unknown>;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) {
    invalid('size');
  }
  if (typeof sha256 !== 'string' || !SHA256.test(sha256.toLowerCase())) {
    invalid('sha256');
  }
  if (
    typeof originalName !== 'string' ||
    originalName.length === 0 ||
    originalName.length > 255 ||
    originalName.includes('/') ||
    originalName.includes('\u0000')
  ) {
    invalid('originalName');
  }
  const modified = parseModified(fileModifiedAt);
  if (
    typeof mime !== 'string' ||
    !MEDIA.test(mime.toLowerCase()) ||
    REFUSED.has(mime.toLowerCase())
  ) {
    throw new UnsupportedMediaTypeException({ code: 'UNSUPPORTED_MEDIA_TYPE', params: {} });
  }
  if (size > maxBytes) {
    throw new HttpException(
      { code: 'FILE_TOO_LARGE', params: { max: maxBytes } },
      HttpStatus.PAYLOAD_TOO_LARGE,
    );
  }
  return {
    size,
    mime: mime.toLowerCase(),
    sha256: sha256.toLowerCase(),
    originalName,
    ...(modified && { fileModifiedAt: modified }),
  };
}

function parseModified(value: unknown): Date | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string' || !ISO_DATE.test(value)) {
    invalid('fileModifiedAt');
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date.getTime() > Date.now() + FUTURE_SLACK_MS) {
    invalid('fileModifiedAt');
  }
  return date;
}
