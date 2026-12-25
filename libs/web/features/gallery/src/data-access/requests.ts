/** The most ids one request about photos carries. */
export const MAX_IDS = 500;

export function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** The photo a refusal is about, when it is there no more: someone else deleted or hid it. */
export function goneId(failure: unknown): string | null {
  const error = (failure as { error?: { code?: string; params?: { id?: string } } } | null)?.error;
  return error?.code === 'NOT_FOUND' ? (error.params?.id ?? null) : null;
}
