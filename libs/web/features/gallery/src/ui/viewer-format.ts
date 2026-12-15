/** `UTC+3`, `UTC+5:30`, `UTC−2`, `UTC` for an offset in minutes east of UTC. */
export function formatOffset(minutes: number): string {
  if (minutes === 0) return 'UTC';
  const sign = minutes > 0 ? '+' : '−';
  const abs = Math.abs(minutes);
  const m = abs % 60;
  return `UTC${sign}${Math.floor(abs / 60)}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/**
 * A capture time as shot (wall-clock text, formatted at UTC so no zone shifts it), with its
 * offset when the file states one.
 */
export function formatTaken(
  takenAt: { local: string; offset: number | null },
  lang: string,
  dateStyle: 'full' | 'medium' = 'full',
): string {
  const text = new Intl.DateTimeFormat(lang, {
    dateStyle,
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${takenAt.local}Z`));
  return takenAt.offset === null ? text : `${text} (${formatOffset(takenAt.offset)})`;
}

/** An instant (upload time) in the reader's own zone. */
export function formatInstant(iso: string, lang: string): string {
  return new Intl.DateTimeFormat(lang, { dateStyle: 'long' }).format(new Date(iso));
}

/** `Apple iPhone 15`, but `Canon EOS R5` when the model already names the make. */
export function cameraName(make: string | null, model: string | null): string {
  if (!make) return model ?? '';
  if (!model) return make;
  return model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
}
