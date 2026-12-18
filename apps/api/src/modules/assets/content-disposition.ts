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
