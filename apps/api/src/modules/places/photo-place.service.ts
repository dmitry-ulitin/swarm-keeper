import { Injectable } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import { anyOf, lockToDescribe, placed, visibleAssets } from '../assets/index.js';
import { recordAuditEvent } from '../audit/index.js';
import type { PlaceChange } from './place-input.js';
import {
  type FoundTown,
  NAMES,
  type NameColumns,
  type Names,
  type Spot,
  findTowns,
  nameOf,
  nameSpots,
  namesOf,
} from './towns.js';

/** A place of the same day, and how far in time the photo with it is. */
export interface Suggestion extends Names, Spot {
  minutes: number;
}

export interface PlaceSummary {
  /** How many of the photos have a place, and how many of these were given it by hand. */
  placed: number;
  byHand: number;
  suggestions: Suggestion[];
}

const MAX_SUGGESTIONS = 3;

/** Places given by hand (A11i): towns to choose from, what a selection has, and the giving. */
@Injectable()
export class PhotoPlaceService {
  constructor(private readonly familyDb: FamilyDb) {}

  async towns(ctx: FamilyContext, text: string): Promise<{ towns: FoundTown[] }> {
    return { towns: await this.familyDb.run(ctx, (trx) => findTowns(trx, text)) };
  }

  name(ctx: FamilyContext, spot: Spot): Promise<Names> {
    return this.familyDb.run(ctx, (trx) => nameOf(trx, spot));
  }

  /** Photos of `ids` the caller does not see are left out without a word. */
  summary(ctx: FamilyContext, ids: string[]): Promise<PlaceSummary> {
    return this.familyDb.run(ctx, async (trx) => {
      const chosen = await this.photos(trx, ctx)
        .where('asset.id', '=', anyOf(ids))
        .select(['asset.id', 'assetPlace.assetId as byHand'])
        .select(placed('x24').as('x24'))
        .execute();
      const missing = chosen.filter(({ x24 }) => x24 === null);
      const about = (missing.length > 0 ? missing : chosen).map(({ id }) => id);
      return {
        placed: chosen.length - missing.length,
        byHand: chosen.filter(({ byHand }) => byHand !== null).length,
        suggestions: await this.suggest(trx, ctx, about),
      };
    });
  }

  /**
   * Gives, corrects and takes away places, all or nothing. Answers with what the photos it
   * changed had by hand: sent back, it restores them.
   */
  change(
    ctx: FamilyContext,
    changes: readonly PlaceChange[],
    onlyMissing: boolean,
  ): Promise<{ changed: PlaceChange[] }> {
    return this.familyDb.run(ctx, async (trx) => {
      const ids = changes.flatMap((change) => change.ids);
      await lockToDescribe(trx, ctx, ids);
      const rows = await this.photos(trx, ctx)
        .where('asset.id', '=', anyOf(ids))
        .select(['asset.id', 'assetPlace.latitude', 'assetPlace.longitude'])
        .select(placed('x24').as('x24'))
        .execute();
      const now = new Map(rows.map((row) => [row.id, row]));
      const before = new Map<string, PlaceChange>();
      const given: (Spot & { id: string })[] = [];
      const taken: string[] = [];
      for (const { ids: photos, place } of changes) {
        for (const id of photos) {
          const { latitude, longitude, x24 } = now.get(id)!;
          if (onlyMissing && x24 !== null) continue;
          if (latitude === (place?.latitude ?? null) && longitude === (place?.longitude ?? null)) {
            continue;
          }
          const had = latitude === null || longitude === null ? null : { latitude, longitude };
          const key = had ? `${had.latitude} ${had.longitude}` : '';
          if (!before.has(key)) before.set(key, { ids: [], place: had });
          before.get(key)!.ids.push(id);
          if (place) given.push({ id, ...place });
          else taken.push(id);
        }
      }
      if (taken.length > 0) {
        await trx.deleteFrom('assetPlace').where('assetId', '=', anyOf(taken)).execute();
      }
      if (given.length > 0) await this.give(trx, ctx, given);
      await this.record(trx, ctx, [...taken, ...given.map(({ id }) => id)]);
      return { changed: [...before.values()] };
    });
  }

  private async give(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    given: readonly (Spot & { id: string })[],
  ): Promise<void> {
    const { version, names } = await nameSpots(trx, given);
    await trx
      .insertInto('assetPlace')
      .values(
        given.map(({ id, latitude, longitude }, i) => ({
          ...{ assetId: id, familyId: ctx.familyId, latitude, longitude },
          ...names[i]!,
          placesVersion: version,
        })),
      )
      .onConflict((oc) =>
        oc.column('assetId').doUpdateSet((eb) => ({
          latitude: eb.ref('excluded.latitude'),
          longitude: eb.ref('excluded.longitude'),
          townId: eb.ref('excluded.townId'),
          regionId: eb.ref('excluded.regionId'),
          countryId: eb.ref('excluded.countryId'),
          placesVersion: eb.ref('excluded.placesVersion'),
          updatedAt: new Date(),
        })),
      )
      .execute();
  }

  /**
   * The places of other photos of the same days, by the time as shot: each town once, by the
   * photo nearest in time to one of `about`.
   */
  private async suggest(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    about: readonly string[],
  ): Promise<Suggestion[]> {
    const dated = await trx
      .selectFrom('asset')
      .where('id', '=', anyOf(about))
      .where('takenAtLocal', 'is not', null)
      .select(sql<string>`taken_at_local::date::text`.as('day'))
      .distinct()
      .execute();
    if (dated.length === 0) return [];
    const days = dated.map(({ day }) => day);
    const others = this.photos(trx, ctx)
      .where(sql<boolean>`asset.taken_at_local::date = any(${days}::date[])`)
      .where(sql<boolean>`asset.id <> all(${[...about]}::uuid[])`)
      .select(['asset.id', 'asset.takenAtLocal as at'])
      .select([placed('latitude').as('latitude'), placed('longitude').as('longitude')])
      .select([placed('x24').as('x24'), placed('y24').as('y24')])
      .select(placed('town_id').as('townId'))
      .select(placed('region_id').as('regionId'))
      .select(placed('country_id').as('countryId'));
    const { rows } = await sql<NameColumns & Suggestion>`
      select near.latitude, near.longitude, round(near.seconds / 60)::int as minutes, ${NAMES}
      from (
        -- Without a town, what lies in one cell of some 10 km is one place.
        select distinct on (coalesce(other.town_id::text,
            (other.x24 >> 12) || '.' || (other.y24 >> 12))) other.*, one.seconds
        from (${others}) as other
          cross join lateral (
            select min(abs(extract(epoch from other.at - asset.taken_at_local))) as seconds
            from asset
            where asset.id = any(${[...about]}::uuid[])
              and asset.taken_at_local::date = other.at::date
          ) as one
        where other.x24 is not null
        order by coalesce(other.town_id::text, (other.x24 >> 12) || '.' || (other.y24 >> 12)),
          one.seconds, other.id
      ) as near
        left join place as town on town.id = near.town_id
        left join place as region on region.id = near.region_id
        left join place as country on country.id = near.country_id
      order by near.seconds, near.id
      limit ${MAX_SUGGESTIONS}`.execute(trx);
    return rows.map((row) => ({
      ...{ latitude: row.latitude, longitude: row.longitude, minutes: row.minutes },
      ...namesOf(row),
    }));
  }

  /** The photos and videos the caller sees, with what is known of their places. */
  private photos(trx: Transaction<DB>, ctx: FamilyContext) {
    return visibleAssets(trx, ctx)
      .where('asset.familyId', '=', ctx.familyId)
      .where('asset.kind', 'in', ['photo', 'video'])
      .leftJoin('photoMeta', 'photoMeta.blobId', 'asset.blobId')
      .leftJoin('assetPlace', 'assetPlace.assetId', 'asset.id');
  }

  /** What changed, but not to where: no coordinates in the family's record. */
  private async record(trx: Transaction<DB>, ctx: FamilyContext, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await trx
      .updateTable('asset')
      .set({ updatedAt: new Date() })
      .where('id', '=', anyOf(ids))
      .execute();
    for (const id of ids) {
      await recordAuditEvent(trx, {
        familyId: ctx.familyId,
        actorId: ctx.userId,
        action: 'asset.update',
        targetType: 'asset',
        targetId: id,
        params: { fields: ['place'] },
      });
    }
  }
}
