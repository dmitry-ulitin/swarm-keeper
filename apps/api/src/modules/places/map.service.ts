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
  placed,
  resolveFilter,
  pictureVersions,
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

/** A circle, and the version of the picture on it; 0 without one. */
export interface MapCircle extends Circle {
  pictureVersion: number;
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
const COLUMN = sql`(x24 >> ${sql.lit(MAX_LEVEL - COLUMNS_LEVEL)})`;
const EXTENT = sql`count(*)::int as count, min(x24) as west, max(x24) as east,
  min(y24) as north, max(y24) as south`;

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
      const { rows } = await sql<Column>`select ${COLUMN} as "column", ${EXTENT}
        from (${photos}) as photo group by 1`.execute(trx);
      const somewhere = rows.filter(({ column }) => column !== null);
      const unplaced = rows.find(({ column }) => column === null)?.count ?? 0;
      return { placed: total(somewhere), unplaced, bounds: boundsOf(somewhere) };
    });
  }

  circles(ctx: FamilyContext, query: AreaQuery & FilterQuery): Promise<{ circles: MapCircle[] }> {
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
      const circles = toCircles(rows, zoom);
      const versions = await pictureVersions(
        trx,
        circles.flatMap(({ assetId }) => assetId ?? []),
      );
      return {
        circles: circles.map((circle) => ({
          ...circle,
          pictureVersion: versions.get(circle.assetId ?? '') ?? 0,
        })),
      };
    });
  }

  place(ctx: FamilyContext, query: FilterQuery): Promise<MapPlace> {
    const asked = parseFilter(query);
    if (asked.place === null || asked.place === 'none') throw invalid('place');
    return this.familyDb.run(ctx, async (trx) => {
      const photos = await this.photos(trx, ctx, asked);
      // Finding the photos is what takes time, so their names and their extent come from one pass.
      const { rows } = await sql<NamedGroup & Column & { byName: boolean }>`
        select photo.*, town.name_en as "townEn", town.name_ru as "townRu",
          region.name_en as "regionEn", region.name_ru as "regionRu",
          country.name_en as "countryEn", country.name_ru as "countryRu"
        from (
          select town_id as "townId", region_id as "regionId", country_id as "countryId",
            ${COLUMN} as "column", grouping(${COLUMN}) = 1 as "byName", ${EXTENT}
          from (${photos}) as photo
          group by grouping sets ((town_id, region_id, country_id), (${COLUMN}))
        ) as photo
          left join place as town on town.id = photo."townId"
          left join place as region on region.id = photo."regionId"
          left join place as country on country.id = photo."countryId"`.execute(trx);
      return {
        ...namesOf(rows.filter(({ byName }) => byName)),
        bounds: boundsOf(rows.filter(({ byName }) => !byName)),
      };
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
      .leftJoin('assetPlace', (join) =>
        join
          .onRef('assetPlace.assetId', '=', 'asset.id')
          .on('assetPlace.familyId', '=', ctx.familyId),
      )
      .select(['asset.id', 'asset.sortAt', 'asset.status'])
      .select([placed('x24').as('x24'), placed('y24').as('y24')])
      .select(placed('town_id').as('townId'))
      .select(placed('region_id').as('regionId'))
      .select(placed('country_id').as('countryId'));
  }
}

/** Photos of one column of the world; null: those without a place. */
interface Column {
  column: number | null;
  count: number;
  west: number;
  east: number;
  north: number;
  south: number;
}

const total = (groups: readonly { count: number }[]) =>
  groups.reduce((sum, { count }) => sum + count, 0);

/** The smallest part of the world with all these columns, each with a place. */
function boundsOf(columns: readonly Column[]): Bounds | null {
  if (columns.length === 0) return null;
  const inOrder = [...columns].sort((a, b) => a.west - b.west);
  const { west, east } = tightest(inOrder.flatMap((column) => [column.west, column.east]));
  return {
    west: longitudeOf(west),
    south: latitudeOf(Math.max(...columns.map((column) => column.south))),
    east: longitudeOf(east),
    north: latitudeOf(Math.min(...columns.map((column) => column.north))),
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
    count: total(groups),
    town: town && placeName(town.townEn, town.townRu),
    region: region && placeName(region.regionEn, region.regionRu),
    country: country && placeName(country.countryEn, country.countryRu),
    towns: towns.slice(0, TOWNS),
    otherTowns: Math.max(0, towns.length - TOWNS),
  };
}
