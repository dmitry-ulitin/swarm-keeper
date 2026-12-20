/** A piece of a search fragment: plain, or a matched word. */
export interface SnippetPart {
  text: string;
  mark: boolean;
}

/**
 * Cuts a fragment into plain and marked parts by the server's `[start, end)` ranges (UTF-16):
 * ranges are clamped to the text, sorted, and overlapping ones merged.
 */
export function snippetParts(text: string, highlights: readonly number[][]): SnippetPart[] {
  const ranges = highlights
    .map(([a = 0, b = 0]) => [
      Math.max(0, Math.min(a, text.length)),
      Math.max(0, Math.min(b, text.length)),
    ])
    .filter(([a, b]) => b! > a!)
    .sort((x, y) => x[0]! - y[0]!);
  const merged: number[][] = [];
  for (const [a, b] of ranges) {
    const last = merged.at(-1);
    if (last && a! <= last[1]!) last[1] = Math.max(last[1]!, b!);
    else merged.push([a!, b!]);
  }
  const parts: SnippetPart[] = [];
  let at = 0;
  for (const [a, b] of merged) {
    if (a! > at) parts.push({ text: text.slice(at, a), mark: false });
    parts.push({ text: text.slice(a, b), mark: true });
    at = b!;
  }
  if (at < text.length || parts.length === 0) parts.push({ text: text.slice(at), mark: false });
  return parts;
}
