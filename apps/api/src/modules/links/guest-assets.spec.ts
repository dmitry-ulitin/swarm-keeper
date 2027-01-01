import type { INestApplication } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DB, type Database, FamilyDb } from '../../database/index.js';
// Test helpers of another module: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { guestContext } from './find-link.js';
import { guestAssets } from './guest-assets.js';
import { type Person, linkKit, startLinksApp } from './testing.js';

describe('what friends see of an album', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  const kit = linkKit(() => ({ app, db, auth }));

  beforeAll(async () => {
    ({ app, db, auth } = await startLinksApp());
  });
  afterAll(() => app?.close());

  /** What friends see, sorted; as a guest's request would ask, unless in another family. */
  async function seen(who: Person, albumId: string): Promise<string[]> {
    const ctx = guestContext({ id: albumId, familyId: who.ctx.familyId, albumId });
    const rows = await app
      .get(FamilyDb)
      .run(ctx, (trx) => guestAssets(trx, albumId).select('asset.id').execute());
    return rows.map((row) => row.id).sort();
  }

  const change = (who: Person, fn: (trx: Transaction<DB>) => Promise<unknown>) =>
    kit.inFamily(who, fn);

  /** An album of the author's holding every mix, and one photo left outside it. */
  async function holding(visibility: 'family' | 'private') {
    const family = kit.newFamily();
    const author = await family.person();
    const relative = await family.person();
    const albumId = (await kit.album(author, { visibility })).id;
    const ownFamily = await kit.seed(author);
    const ownPrivate = await kit.seed(author, { visibility: 'private' });
    const relativeFamily = await kit.seed(relative, { kind: 'video' });
    const relativePrivate = await kit.seed(relative, { visibility: 'private' });
    const trashed = await kit.seed(author, { deleted: true });
    const document = await kit.seed(author, { kind: 'document' });
    const joined = await kit.joined(author, [{}, {}]);
    await kit.seed(author);
    for (const id of [
      ownFamily.id,
      ownPrivate.id,
      relativeFamily.id,
      relativePrivate.id,
      trashed.id,
      document.id,
      joined.pages[0]!.id,
    ]) {
      await kit.link(author, albumId, id);
    }
    return {
      author,
      albumId,
      ownFamily: ownFamily.id,
      ownPrivate: ownPrivate.id,
      relativeFamily: relativeFamily.id,
    };
  }

  it('shows of a family album what the whole family sees', async () => {
    const a = await holding('family');
    expect(await seen(a.author, a.albumId)).toEqual([a.ownFamily, a.relativeFamily].sort());
  });

  it("shows of a private album only what is the author's", async () => {
    const a = await holding('private');
    expect(await seen(a.author, a.albumId)).toEqual([a.ownFamily, a.ownPrivate].sort());
  });

  it('follows a change at once', async () => {
    const a = await holding('family');
    await change(a.author, (trx) =>
      trx
        .updateTable('asset')
        .set({ visibility: 'private' })
        .where('id', '=', a.relativeFamily)
        .execute(),
    );
    expect(await seen(a.author, a.albumId)).toEqual([a.ownFamily]);
    await change(a.author, (trx) =>
      trx
        .updateTable('asset')
        .set({ deletedAt: new Date() })
        .where('id', '=', a.ownFamily)
        .execute(),
    );
    expect(await seen(a.author, a.albumId)).toEqual([]);

    const b = await holding('private');
    await change(b.author, (trx) =>
      trx.deleteFrom('albumAsset').where('assetId', '=', b.ownPrivate).execute(),
    );
    expect(await seen(b.author, b.albumId)).toEqual([b.ownFamily]);
    await change(b.author, (trx) =>
      trx.updateTable('album').set({ visibility: 'family' }).where('id', '=', b.albumId).execute(),
    );
    expect(await seen(b.author, b.albumId)).toEqual([b.ownFamily, b.relativeFamily].sort());
  });

  it('shows nothing of a hidden album', async () => {
    for (const visibility of ['family', 'private'] as const) {
      const a = await holding(visibility);
      await change(a.author, (trx) =>
        trx
          .updateTable('album')
          .set({ hiddenWithMemberAt: new Date() })
          .where('id', '=', a.albumId)
          .execute(),
      );
      expect(await seen(a.author, a.albumId)).toEqual([]);
    }
  });

  it("shows nothing of another family's album", async () => {
    const a = await holding('family');
    const stranger = await kit.newFamily().person();
    expect(await seen(stranger, a.albumId)).toEqual([]);
  });
});
