import { type RawBuilder, sql } from 'kysely';
import type { FamilyContext } from '../../database/index.js';
import { type Cells, inCells } from './place-cells.js';

/*
 * Where a photo was taken: as somebody said (`asset_place`, A11i), else as its file says
 * (`photo_meta`). Every read of places goes through here, or the map, its numbers, the search and
 * the filter would not speak of the same photos.
 */

interface PlaceColumns {
  latitude: number;
  longitude: number;
  x24: number;
  y24: number;
  town_id: number;
  region_id: number;
  country_id: number;
}

/**
 * A column of the place that counts, in a query that has left-joined both tables. One given by
 * hand may have no names, which are then not those of the file.
 */
export const placed = <K extends keyof PlaceColumns>(column: K) =>
  sql<PlaceColumns[K] | null>`case when asset_place.asset_id is null
    then photo_meta.${sql.raw(column)} else asset_place.${sql.raw(column)} end`;

/** Whether the row of `asset`, by its table's name, has no place given by hand. */
export const asFileSays = sql<boolean>`not exists (
  select from asset_place where asset_place.asset_id = asset.id)`;

/** Whether the row's asset was taken in one of the cells. Each table is read by its own index. */
export const takenIn = (ctx: FamilyContext, cells: Cells): RawBuilder<boolean> =>
  sql<boolean>`asset.id in (
    select asset_place.asset_id from asset_place
    where asset_place.family_id = ${ctx.familyId} and ${inCells(cells, 'asset_place')}
    union all
    select asset.id from photo_meta join asset on asset.blob_id = photo_meta.blob_id
    where photo_meta.family_id = ${ctx.familyId} and asset.family_id = ${ctx.familyId}
      and ${inCells(cells, 'photo_meta')} and ${asFileSays})`;

/** Whether nobody says where the row's asset was taken: neither its file nor a person. */
export const withoutPlace = sql<boolean>`${asFileSays} and not exists (
  select from photo_meta
  where photo_meta.blob_id = asset.blob_id and photo_meta.x24 is not null)`;
