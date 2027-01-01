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
