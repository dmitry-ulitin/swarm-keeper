/**
 * Items stay in the trash this long, then the nightly purge deletes them for good. A member who
 * leaves or is removed is told the same span for their private files. Lives here, not in assets,
 * because identity names the date in its emails and assets already depends on identity.
 */
export const TRASH_DAYS = 30;
