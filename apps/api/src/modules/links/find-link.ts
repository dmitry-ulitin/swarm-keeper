import { sql } from 'kysely';
import { type Database, type FamilyContext, SYSTEM_ACTOR } from '../../database/index.js';
import { isSecret } from './secret.js';

export interface OpenLink {
  id: string;
  familyId: string;
  albumId: string;
}

/**
 * The link known by `secret`, whatever family it is of; null for an unknown or malformed one. A
 * transaction of its own that sets only app.link_secret, which the album_link_by_secret policy
 * reads: it shows that one link and nothing else. Family work then runs in `FamilyDb.run` with
 * `guestContext`.
 */
export async function findLink(db: Database, secret: string): Promise<OpenLink | null> {
  if (!isSecret(secret)) return null;
  return db.transaction().execute(async (trx) => {
    await sql`select set_config('app.link_secret', ${secret}, true)`.execute(trx);
    const link = await trx
      .selectFrom('albumLink')
      .select(['id', 'familyId', 'albumId'])
      .where('secret', '=', secret)
      .executeTakeFirst();
    return link ?? null;
  });
}

/** A friend's request has no person behind it: the link's family, and nobody in it. */
export const guestContext = (link: OpenLink): FamilyContext => ({
  familyId: link.familyId,
  userId: SYSTEM_ACTOR,
});
