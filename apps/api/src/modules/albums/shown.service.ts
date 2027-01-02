import { ConflictException, Injectable } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { type DB, type FamilyContext, FamilyDb, unlessDeadlocked } from '../../database/index.js';
import {
  MAX_IDS,
  hideOwnTrashedIn,
  ownTrashedFamily,
  setVisibilityIn,
  visibleAlbums,
  visibleAssets,
} from '../assets/index.js';
import { JobsService } from '../jobs/index.js';
import { makeAlbumPrivate, othersPhotos } from './albums.service.js';

/** What everyone in the family sees; `canHide`: some of it is the caller's to make private. */
export interface Shown {
  /** Photos and videos. */
  photos: number;
  documents: number;
  albums: number;
  /**
   * The caller's own things in the trash that the family saw: whoever manages the archive finds
   * them there, and everyone sees them again once restored.
   */
  trash: number;
  canHide: boolean;
  /** The links for friends that making things private has just closed; 0 when only counted. */
  closedLinks: number;
}

/**
 * What a newcomer would see at once (A12): someone alone in their archive has no locks on the
 * screen to tell by, so they are told before they invite, and may take their own things back.
 */
@Injectable()
export class ShownService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  count(ctx: FamilyContext): Promise<Shown> {
    return this.familyDb.run(ctx, (trx) => shown(trx, ctx));
  }

  /**
   * Makes private whatever the caller could make private one by one, and their own things in the
   * trash, and answers what is left, and how many links for friends were closed by it.
   * Only while they are alone: it must never take photos away from relatives.
   */
  hide(ctx: FamilyContext): Promise<Shown> {
    const work = async (trx: Transaction<DB>) => {
      // A joining insert holds a share of this row: one of the two waits for the other.
      await trx
        .selectFrom('organization')
        .select('id')
        .where('id', '=', ctx.familyId)
        .forUpdate()
        .execute();
      const members = await trx
        .selectFrom('member')
        .select('userId')
        .where('organizationId', '=', ctx.familyId)
        .execute();
      if (members.length !== 1) throw new ConflictException({ code: 'NOT_ALONE', params: {} });

      // The albums first: those keep their photos, which leave only albums that stay the family's.
      const albums = await ownAlbums(trx, ctx).orderBy('album.id').forUpdate('album').execute();
      let closedLinks = 0;
      for (const { id } of albums) {
        if (await makeAlbumPrivate(trx, ctx, id)) closedLinks++;
      }
      const assets = await ownAssets(trx, ctx).orderBy('asset.id').execute();
      const ids = assets.map((row) => row.id);
      for (let i = 0; i < ids.length; i += MAX_IDS) {
        await setVisibilityIn(trx, ctx, ids.slice(i, i + MAX_IDS), 'private', this.jobs, true);
      }
      await hideOwnTrashedIn(trx, ctx, this.jobs);
      return { ...(await shown(trx, ctx)), closedLinks };
    };
    return unlessDeadlocked(() => this.familyDb.run(ctx, work));
  }
}

const familyAssets = (trx: Transaction<DB>, ctx: FamilyContext) =>
  visibleAssets(trx, ctx)
    .where('asset.familyId', '=', ctx.familyId)
    .where('asset.visibility', '=', 'family');

const ownAssets = (trx: Transaction<DB>, ctx: FamilyContext) =>
  familyAssets(trx, ctx).where('asset.ownerId', '=', ctx.userId).select('asset.id');

const familyAlbums = (trx: Transaction<DB>, ctx: FamilyContext) =>
  visibleAlbums(trx, ctx).where('album.visibility', '=', 'family');

/** The caller's family albums that may become private: nobody else added to them. */
const ownAlbums = (trx: Transaction<DB>, ctx: FamilyContext) =>
  familyAlbums(trx, ctx)
    .where('album.authorId', '=', ctx.userId)
    .where((eb) => eb.not(eb.exists(othersPhotos(ctx, eb.ref('album.id')))))
    .select('album.id');

async function shown(trx: Transaction<DB>, ctx: FamilyContext): Promise<Shown> {
  const { photos, documents } = await familyAssets(trx, ctx)
    .select(({ fn }) => [
      fn.countAll<string>().filterWhere('asset.kind', 'in', ['photo', 'video']).as('photos'),
      fn.countAll<string>().filterWhere('asset.kind', '=', 'document').as('documents'),
    ])
    .executeTakeFirstOrThrow();
  const { albums } = await familyAlbums(trx, ctx)
    .select(({ fn }) => fn.countAll<string>().as('albums'))
    .executeTakeFirstOrThrow();
  const trash = await ownTrashedFamily(trx, ctx)
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .executeTakeFirstOrThrow();
  const own =
    (await ownAssets(trx, ctx).limit(1).executeTakeFirst()) ??
    (await ownAlbums(trx, ctx).limit(1).executeTakeFirst());
  return {
    photos: Number(photos),
    documents: Number(documents),
    albums: Number(albums),
    trash: Number(trash.count),
    canHide: own !== undefined || Number(trash.count) > 0,
    closedLinks: 0,
  };
}
