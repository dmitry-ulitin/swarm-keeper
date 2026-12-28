import { Injectable } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import {
  type AskedFilter,
  type FilterQuery,
  LOCAL_TEXT,
  MAX_LEVEL,
  type PlaceName,
  invalid,
  matchingAssets,
  parseFilter,
  placeName,
  resolveFilter,
} from '../assets/index.js';
import { type Bounds, latitudeOf, longitudeOf, tightest } from './bounds.js';
import { type Cell, type Circle, toCircles } from './circles.js';
import { type AreaQuery, parseArea } from './map-input.js';

export interface MapSummary {
  /** Photos and videos with a place, and those without one. */
  placed: number;
  unplaced: number;
  bounds: Bounds | null;
}

export interface MapPlace {
  count: number;
  /** The names all its photos share, of those that have a name. */
  town: PlaceName | null;
  region: PlaceName | null;
  country: PlaceName | null;
  /** The towns with the most photos, and how many more there are. */
  towns: { name: PlaceName; count: number }[];
  otherTowns: number;
  bounds: Bounds | null;
}

const TOWNS = 3;
/** Bounds are found from the first and last photo of each of so many columns of the world. */
const COLUMNS_LEVEL = 10;

/**
 * Photos and videos on the map, of those the caller sees and `filter` keeps: every number here is
 * counted by the timeline's own condition.
 */
@Injectable()
export class MapService {
  constructor(private readonly familyDb: FamilyDb) {}

  summary(ctx: FamilyContext, query: FilterQuery): Promise<MapSummary> {
    const asked = parseFilter(query);
    return this.familyDb.run(ctx, async (trx) => {
      const photos = await this.photos(trx, ctx, asked);
      const { rows } = await sql<{ placed: number; unplaced: number }>`
        select count(x24)::int as placed, (count(*) - count(x24))::int as unplaced
        from (${photos}) as photo`.execute(trx);
      return { ...rows[0]!, bounds: await boundsOf(trx, photos) };
    });
  }

  circles(ctx: FamilyContext, query: AreaQuery & FilterQuery): Promise<{ circles: Circle[] }> {
    const { zoom, level, columns, rows: across } = parseArea(query);
    const asked = parseFilter(query);
    return this.familyDb.run(ctx, async (trx) => {
      const photos = await this.photos(trx, ctx, asked);
      const inColumns = columns.map(({ from, to }) => sql`x24 between ${from}::int and ${to}::int`);
      const shift = sql.lit(MAX_LEVEL - level);
      const { rows } = await sql<Cell>`
        select x24 >> ${shift} as x, y24 >> ${shift} as y, count(*)::int as count,
          avg(x24)::float8 as x24, avg(y24)::float8 as y24,
          (array_agg(id order by sort_at desc, id desc) filter (where status = 'ready'))[1]
            as "assetId",
          to_char(max(sort_at) filter (where status = 'ready'), ${LOCAL_TEXT}) as newest
        from (${photos}) as photo
        where (${sql.join(inColumns, sql` or `)})
          and y24 between ${across.from}::int and ${across.to}::int
        group by 1, 2`.execute(trx);
      return { circles: toCircles(rows, zoom) };
    });
  }

  place(ctx: FamilyContext, query: FilterQuery): Promise<MapPlace> {
    const asked = parseFilter(query);
    if (asked.place === null || asked.place === 'none') throw invalid('place');
    return this.familyDb.run(ctx, async (trx) => {
      const photos = await this.photos(trx, ctx, asked);
      const { rows } = await sql<NamedGroup>`
        select photo.*, town.name_en as "townEn", town.name_ru as "townRu",
          region.name_en as "regionEn", region.name_ru as "regionRu",
          country.name_en as "countryEn", country.name_ru as "countryRu"
        from (
          select town_id as "townId", region_id as "regionId", country_id as "countryId",
            count(*)::int as count
          from (${photos}) as photo group by 1, 2, 3
        ) as photo
          left join place as town on town.id = photo."townId"
          left join place as region on region.id = photo."regionId"
          left join place as country on country.id = photo."countryId"`.execute(trx);
      return { ...namesOf(rows), bounds: await boundsOf(trx, photos) };
    });
  }

  /** The photos asked for, each with its place on the grid and the ids of its names. */
  private async photos(trx: Transaction<DB>, ctx: FamilyContext, asked: AskedFilter) {
    // Compiling the plan would take longer than running it.
    await sql`select set_config('jit', 'off', true)`.execute(trx);
    const filter = await resolveFilter(trx, ctx, asked);
    return matchingAssets(trx, ctx, filter)
      .leftJoin('photoMeta', (join) =>
        join
          .onRef('photoMeta.blobId', '=', 'asset.blobId')
          .on('photoMeta.familyId', '=', ctx.familyId),
      )
      .select(['asset.id', 'asset.sortAt', 'asset.status', 'photoMeta.x24', 'photoMeta.y24'])
      .select(['photoMeta.townId', 'photoMeta.regionId', 'photoMeta.countryId']);
  }
}

type Photos = Awaited<ReturnType<MapService['photos']>>;

async function boundsOf(trx: Transaction<DB>, photos: Photos): Promise<Bounds | null> {
  const shift = sql.lit(MAX_LEVEL - COLUMNS_LEVEL);
  const { rows } = await sql<{ west: number; east: number; north: number; south: number }>`
    select min(x24) as west, max(x24) as east, min(y24) as north, max(y24) as south
    from (${photos}) as photo where x24 is not null
    group by x24 >> ${shift} order by 1`.execute(trx);
  if (rows.length === 0) return null;
  const { west, east } = tightest(rows.flatMap((column) => [column.west, column.east]));
  return {
    west: longitudeOf(west),
    south: latitudeOf(Math.max(...rows.map((column) => column.south))),
    east: longitudeOf(east),
    north: latitudeOf(Math.min(...rows.map((column) => column.north))),
  };
}

/** Photos of the same town, region and country. */
interface NamedGroup {
  count: number;
  townId: number | null;
  regionId: number | null;
  countryId: number | null;
  townEn: string | null;
  townRu: string | null;
  regionEn: string | null;
  regionRu: string | null;
  countryEn: string | null;
  countryRu: string | null;
}

function namesOf(groups: readonly NamedGroup[]): Omit<MapPlace, 'bounds'> {
  const named = groups.filter((group) => group.countryId ?? group.regionId ?? group.townId);
  const shared = (id: 'townId' | 'regionId' | 'countryId') =>
    new Set(named.map((group) => group[id])).size === 1 ? named[0]! : null;
  const [town, region, country] = [shared('townId'), shared('regionId'), shared('countryId')];
  // A town lies in one region of one country, so it has one group.
  const towns = named
    .flatMap(({ townEn, townRu, count }) => {
      const name = placeName(townEn, townRu);
      return name ? [{ name, count }] : [];
    })
    .sort((a, b) => b.count - a.count || (a.name.en < b.name.en ? -1 : 1));
  return {
    count: groups.reduce((sum, { count }) => sum + count, 0),
    town: town && placeName(town.townEn, town.townRu),
    region: region && placeName(region.regionEn, region.regionRu),
    country: country && placeName(country.countryEn, country.countryRu),
    towns: towns.slice(0, TOWNS),
    otherTowns: Math.max(0, towns.length - TOWNS),
  };
}
