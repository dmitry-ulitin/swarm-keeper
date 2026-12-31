/**
 * `Content-Disposition` for downloading (or, `inline`, opening) a file under its original name (RFC 6266): `filename*`
 * carries the exact name in UTF-8 (RFC 5987), and `filename` an ASCII stand-in for clients that
 * do not read it, without quotes or backslashes that would end or escape the quoted string.
 */
export function contentDisposition(
  name: string,
  type: 'attachment' | 'inline' = 'attachment',
): string {
  const ascii = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]|["\\]/g, '_');
  // encodeURIComponent leaves ' ( ) * bare, which RFC 5987's attr-char does not allow.
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** A converted file's name: its extension becomes `.jpg`. */
export function jpegName(name: string): string {
  const dot = name.lastIndexOf('.');
  return `${dot > 0 ? name.slice(0, dot) : name}.jpg`;
}

/** The name of a corrected copy (A8c): the uploaded file's, unless the copy is a JPEG and it was not. */
export const copyName = (name: string, mime: string): string =>
  mime === 'image/jpeg' && !/\.jpe?g$/i.test(name) ? jpegName(name) : name;
