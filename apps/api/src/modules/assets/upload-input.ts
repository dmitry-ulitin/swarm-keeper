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
}

const SHA256 = /^[0-9a-f]{64}$/;
/** Photos and videos; documents arrive with archive step A8. */
const MEDIA = /^(image|video)\/[a-z0-9][a-z0-9.+-]*$/;

function invalid(field: string): never {
  throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });
}

export function parseUploadInput(body: unknown, maxBytes: number): UploadInput {
  if (!body || typeof body !== 'object') {
    invalid('body');
  }
  const { size, mime, sha256, originalName } = body as Record<string, unknown>;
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
  if (typeof mime !== 'string' || !MEDIA.test(mime.toLowerCase())) {
    throw new UnsupportedMediaTypeException({ code: 'UNSUPPORTED_MEDIA_TYPE', params: {} });
  }
  if (size > maxBytes) {
    throw new HttpException(
      { code: 'FILE_TOO_LARGE', params: { max: maxBytes } },
      HttpStatus.PAYLOAD_TOO_LARGE,
    );
  }
  return { size, mime: mime.toLowerCase(), sha256: sha256.toLowerCase(), originalName };
}
