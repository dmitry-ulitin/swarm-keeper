import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// Test helpers of the assets module: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { startArchiveApp, withCopy } from '../assets/testing.js';
// A link's secret, as the links module makes it.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { newSecret } from '../links/secret.js';
import type { Auth } from './create-auth.js';
import {
  countPrivateFiles,
  hidePrivateAlbums,
  restoreMemberFiles,
  trashPrivateFiles,
} from './member-files.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const run = <T>(who: Person, fn: Parameters<FamilyDb['run']>[1]) =>
  app.get(FamilyDb).run(who.ctx, fn) as Promise<T>;

const row = (who: Person, id: string) =>
  run<{ deletedAt: Date | null; deletedBy: string | null; trashedWithMember: boolean }>(
    who,
    (trx) =>
      trx
        .selectFrom('asset')
        .select(['deletedAt', 'deletedBy', 'trashedWithMember'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
  );

const events = (who: Person, action: string) =>
  run<{ targetId: string | null; actorId: string | null }[]>(who, (trx) =>
    trx
      .selectFrom('auditEvent')
      .select(['targetId', 'actorId'])
      .where('familyId', '=', who.ctx.familyId)
      .where('action', '=', action)
      .execute(),
  );

describe('member files', () => {
  it("trashes only the member's live private assets and marks them", async () => {
    const fam = newFamily();
    const member = await fam.person();
    const admin = await fam.person('admin');
    const a = await seed(member, { visibility: 'private' });
    const b = await seed(member, { visibility: 'family' });
    const c = await seed(member, { visibility: 'private', deleted: true });
    const trashed = await run<number>(member, (trx) =>
      trashPrivateFiles(trx, member.ctx.familyId, member.ctx.userId, admin.ctx.userId, new Date()),
    );
    expect(trashed).toBe(1);
    expect(await row(member, a.id)).toMatchObject({
      deletedBy: admin.ctx.userId,
      trashedWithMember: true,
    });
    expect((await row(member, a.id)).deletedAt).not.toBeNull();
    expect(await row(member, b.id)).toMatchObject({ deletedAt: null, trashedWithMember: false });
    expect(await row(member, c.id)).toMatchObject({
      deletedBy: member.ctx.userId,
      trashedWithMember: false,
    });
    expect(await events(member, 'asset.delete')).toEqual([
      { targetId: a.id, actorId: admin.ctx.userId },
    ]);
  });

  it('restores marked assets and writes asset.restore', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const a = await seed(member, { visibility: 'private' });
    const c = await seed(member, { visibility: 'private', deleted: true });
    await run(member, (trx) =>
      trashPrivateFiles(trx, member.ctx.familyId, member.ctx.userId, member.ctx.userId, new Date()),
    );
    const restored = await run<string[]>(member, (trx) =>
      restoreMemberFiles(trx, member.ctx.familyId, member.ctx.userId),
    );
    expect(restored).toEqual([a.id]);
    expect(await row(member, a.id)).toEqual({
      deletedAt: null,
      deletedBy: null,
      trashedWithMember: false,
    });
    expect((await row(member, c.id)).deletedAt).not.toBeNull();
    expect(await events(member, 'asset.restore')).toEqual([
      { targetId: a.id, actorId: member.ctx.userId },
    ]);
  });

  it('leaves a marked asset in the trash, unmarked, when the owner has the same bytes live', async () => {
    const member = await newFamily().person();
    const a = await seed(member, { visibility: 'private' });
    await run(member, (trx) =>
      trashPrivateFiles(trx, member.ctx.familyId, member.ctx.userId, member.ctx.userId, new Date()),
    );
    await seed(member, { visibility: 'private', blobId: a.blobId });
    const restored = await run<string[]>(member, (trx) =>
      restoreMemberFiles(trx, member.ctx.familyId, member.ctx.userId),
    );
    expect(restored).toEqual([]);
    const after = await row(member, a.id);
    expect(after.deletedAt).not.toBeNull();
    expect(after.trashedWithMember).toBe(false);
  });

  it('does the same when the live one is turned, or the marked one was', async () => {
    for (const turned of ['live', 'marked'] as const) {
      const member = await newFamily().person();
      const a = await seed(member, { visibility: 'private' });
      await run(member, (trx) =>
        trashPrivateFiles(
          trx,
          member.ctx.familyId,
          member.ctx.userId,
          member.ctx.userId,
          new Date(),
        ),
      );
      const live = await seed(member, { visibility: 'private', blobId: a.blobId });
      await withCopy(app, member.ctx, turned === 'live' ? live.id : a.id);
      expect(
        await run<string[]>(member, (trx) =>
          restoreMemberFiles(trx, member.ctx.familyId, member.ctx.userId),
        ),
      ).toEqual([]);
      expect((await row(member, a.id)).deletedAt).not.toBeNull();
    }
  });

  it('does nothing in another family', async () => {
    const member = await newFamily().person();
    const other = await newFamily().person();
    const a = await seed(member, { visibility: 'private' });
    const trashed = await run<number>(other, (trx) =>
      trashPrivateFiles(trx, other.ctx.familyId, member.ctx.userId, other.ctx.userId, new Date()),
    );
    expect(trashed).toBe(0);
    expect((await row(member, a.id)).deletedAt).toBeNull();
  });

  it('counts live private files only', async () => {
    const member = await newFamily().person();
    await seed(member, { visibility: 'private' });
    await seed(member, { visibility: 'private' });
    await seed(member, { visibility: 'family' });
    await seed(member, { visibility: 'private', deleted: true });
    expect(
      await run<number>(member, (trx) =>
        countPrivateFiles(trx, member.ctx.familyId, member.ctx.userId),
      ),
    ).toBe(2);
  });

  it("hides the member's private albums, never their family ones, and brings them back", async () => {
    const fam = newFamily();
    const member = await fam.person();
    const other = await fam.person();
    const makeAlbum = (who: Person, visibility: 'private' | 'family') =>
      run<{ id: string }>(who, (trx) =>
        trx
          .insertInto('album')
          .values({ familyId: who.ctx.familyId, authorId: who.ctx.userId, title: 'A', visibility })
          .returning('id')
          .executeTakeFirstOrThrow(),
      );
    const mine = await makeAlbum(member, 'private');
    const ours = await makeAlbum(member, 'family');
    const theirs = await makeAlbum(other, 'private');
    const hiddenAt = (id: string) =>
      run<{ hiddenWithMemberAt: Date | null }>(member, (trx) =>
        trx
          .selectFrom('album')
          .select('hiddenWithMemberAt')
          .where('id', '=', id)
          .executeTakeFirstOrThrow(),
      );
    const now = new Date();
    const hidden = await run<number>(member, (trx) =>
      hidePrivateAlbums(trx, member.ctx.familyId, member.ctx.userId, member.ctx.userId, now),
    );
    expect(hidden).toBe(1);
    expect((await hiddenAt(mine.id)).hiddenWithMemberAt).toEqual(now);
    expect((await hiddenAt(ours.id)).hiddenWithMemberAt).toBeNull();
    expect((await hiddenAt(theirs.id)).hiddenWithMemberAt).toBeNull();
    await run(member, (trx) => restoreMemberFiles(trx, member.ctx.familyId, member.ctx.userId));
    expect((await hiddenAt(mine.id)).hiddenWithMemberAt).toBeNull();
  });

  it('a leaving author closes the links of private albums, not of family ones', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const admin = await fam.person('admin');
    const { familyId, userId } = member.ctx;
    const openAlbum = (visibility: 'private' | 'family') =>
      run<string>(member, async (trx) => {
        const { id } = await trx
          .insertInto('album')
          .values({ familyId, authorId: userId, title: 'A', visibility })
          .returning('id')
          .executeTakeFirstOrThrow();
        const link = await trx
          .insertInto('albumLink')
          .values({ familyId, albumId: id, secret: newSecret(), openedBy: userId })
          .returning('id')
          .executeTakeFirstOrThrow();
        await trx
          .insertInto('albumLinkZip')
          .values({
            ...{ familyId, linkId: link.id, name: 'a.zip', files: [] },
            ...{ status: 'ready', total: 0, bytes: 0, storageKey: `test/zip-${id}` },
          })
          .execute();
        return id;
      });
    const mine = await openAlbum('private');
    const ours = await openAlbum('family');
    const linked = () =>
      run<{ albumId: string }[]>(member, (trx) =>
        trx.selectFrom('albumLink').select('albumId').where('familyId', '=', familyId).execute(),
      );

    await run(member, (trx) =>
      hidePrivateAlbums(trx, familyId, userId, admin.ctx.userId, new Date()),
    );
    expect(await linked()).toEqual([{ albumId: ours }]);
    expect(
      await run(member, (trx) =>
        trx
          .selectFrom('orphanObject')
          .select('storageKey')
          .where('familyId', '=', familyId)
          .execute(),
      ),
    ).toEqual([{ storageKey: `test/zip-${mine}` }]);
    expect(await events(member, 'album.link-close')).toEqual([
      { targetId: mine, actorId: admin.ctx.userId },
    ]);

    await run(member, (trx) => restoreMemberFiles(trx, familyId, userId));
    expect(await linked()).toEqual([{ albumId: ours }]);
  });
});
