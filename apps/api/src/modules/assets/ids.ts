const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids in routes are UUIDs; anything else is an unknown id, not a database error. */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
