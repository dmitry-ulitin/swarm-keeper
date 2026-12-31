import { Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import { type FamilyContext, FamilyDb } from '../../database/index.js';
import { placed } from './asset-place.js';
import { describeRights, mayDescribe } from './describe-rights.js';
import { isUuid } from './ids.js';
import { type Edits, toEdits } from './picture-edits.js';
import { MAX_LEVEL, cellsText } from './place-cells.js';
import { type PlaceName, placeName } from './place-names.js';
import { tagNames } from './tag-names.js';
import {
  type FilterQuery,
  NO_FILTER,
  type TimelineFilter,
  isFavorite,
  matchingAssets,
  parseFilter,
  resolveFilter,
} from './timeline-filter.js';
import { LOCAL_TEXT } from './timeline.service.js';
import { deleteRights, mayDelete } from './trash/rights.js';
import { type Visibility, mayChangeVisibility, visibleAssets } from './visibility.js';

/** What the viewer's information panel shows about one asset. */
export interface AssetDetails {
  id: string;
  kind: 'photo' | 'video';
  originalName: string;
  takenAt: { local: string; offset: number | null } | null;
  fileModifiedAt: string | null;
  /** When it was uploaded (ISO instant). */
  uploadedAt: string;
  /** Null when the uploader's account is gone. */
  uploadedBy: { name: string } | null;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** Null when the file names no camera, model or lens. */
  camera: { make: string | null; model: string | null; lens: string | null } | null;
  /** Where it was taken; the names are null when none is known. Null: nobody says. */
  place: {
    latitude: number;
    longitude: number;
    /** Its cell on the map, as the timeline's `place` takes it. */
    cell: string;
    town: PlaceName | null;
    region: PlaceName | null;
    country: PlaceName | null;
    /** Somebody said so, whatever the file says. */
    byHand: boolean;
  } | null;
  /** The 720p rendition the viewer plays; null for photos. */
  video: { status: 'processing' | 'ready' | 'failed' } | null;
  /** Whether the caller may move it to the trash. */
  canDelete: boolean;
  /** Who sees it: its owner only, or the whole family. */
  visibility: Visibility;
  /** Whether the caller may change who sees it (its owner). */
  canChangeVisibility: boolean;
  /** The caller's own favorite. */
  favorite: boolean;
  /** What people wrote about it; null: nothing yet. */
  description: string | null;
  /** By name, any case. */
  tags: string[];
  /** Whether the caller may change the description and tags, and turn a photo. */
  canDescribe: boolean;
  /** How its picture is turned. */
  edits: Edits;
}

/** The assets just before (newer) and after (older) one, in timeline order. */
export interface AssetNeighbors {
  previous: string | null;
  next: string | null;
}

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', params: {} });

/** The viewer's reads: one asset's details and its neighbours, among assets the caller sees. */
@Injectable()
export class DetailsService {
  constructor(private readonly familyDb: FamilyDb) {}

  async details(ctx: FamilyContext, id: string): Promise<AssetDetails> {
    if (!isUuid(id)) throw notFound();
    const { row, rights, describing } = await this.familyDb.run(ctx, async (trx) => ({
      rights: await deleteRights(trx, ctx),
      describing: await describeRights(trx, ctx),
      row: await visibleAssets(trx, ctx)
        .innerJoin('blob', 'blob.id', 'asset.blobId')
        .leftJoin('photoMeta', 'photoMeta.blobId', 'asset.blobId')
        .leftJoin('assetPlace', 'assetPlace.assetId', 'asset.id')
        .leftJoin('place as town', (join) => join.on('town.id', '=', placed('town_id')))
        .leftJoin('place as region', (join) => join.on('region.id', '=', placed('region_id')))
        .leftJoin('place as country', (join) => join.on('country.id', '=', placed('country_id')))
        .leftJoin('user', 'user.id', 'asset.ownerId')
        .leftJoin('blobDerivative', (join) =>
          join
            .onRef('blobDerivative.blobId', '=', 'asset.blobId')
            .on('blobDerivative.kind', '=', 'video_720'),
        )
        .where('asset.id', '=', id)
        .where('asset.kind', 'in', ['photo', 'video'])
        .select([
          'asset.id',
          'asset.kind',
          'asset.originalName',
          'asset.ownerId',
          'asset.visibility',
          'asset.status',
          'asset.takenAtOffset',
          'asset.fileModifiedAt',
          'asset.createdAt',
          'asset.description',
          'asset.edits',
          'asset.editsWanted',
          'asset.editsError',
          'asset.pictureVersion',
          'user.name as uploader',
          'blob.mime',
          'blob.size',
          'blob.width',
          'blob.height',
          'blob.durationMs',
          'blob.videoError',
          'photoMeta.cameraMake',
          'photoMeta.cameraModel',
          'photoMeta.lens',
          'assetPlace.assetId as placedByHand',
          'town.nameEn as townEn',
          'town.nameRu as townRu',
          'region.nameEn as regionEn',
          'region.nameRu as regionRu',
          'country.nameEn as countryEn',
          'country.nameRu as countryRu',
          'blobDerivative.id as rendition',
          sql<string | null>`to_char(asset.taken_at_local, ${LOCAL_TEXT})`.as('takenAtLocal'),
          placed('latitude').as('latitude'),
          placed('longitude').as('longitude'),
          placed('x24').as('x24'),
          placed('y24').as('y24'),
          isFavorite(ctx).as('favorite'),
          tagNames.as('tags'),
        ])
        .executeTakeFirst(),
    }));
    if (!row) throw notFound();
    const camera =
      row.cameraMake || row.cameraModel || row.lens
        ? { make: row.cameraMake, model: row.cameraModel, lens: row.lens }
        : null;
    return {
      id: row.id,
      kind: row.kind as AssetDetails['kind'],
      originalName: row.originalName,
      takenAt: row.takenAtLocal ? { local: row.takenAtLocal, offset: row.takenAtOffset } : null,
      fileModifiedAt: row.fileModifiedAt ? new Date(row.fileModifiedAt).toISOString() : null,
      uploadedAt: new Date(row.createdAt).toISOString(),
      uploadedBy: row.uploader === null ? null : { name: row.uploader },
      mime: row.mime,
      size: Number(row.size),
      width: row.width,
      height: row.height,
      durationMs: row.durationMs,
      camera,
      place:
        row.x24 === null || row.y24 === null
          ? null
          : {
              latitude: row.latitude!,
              longitude: row.longitude!,
              cell: cellsText({ level: MAX_LEVEL, cells: [{ x: row.x24, y: row.y24 }] }),
              town: placeName(row.townEn, row.townRu),
              region: placeName(row.regionEn, row.regionRu),
              country: placeName(row.countryEn, row.countryRu),
              byHand: row.placedByHand !== null,
            },
      video:
        row.kind === 'video'
          ? {
              status: row.rendition
                ? 'ready'
                : row.videoError || row.status === 'failed'
                  ? 'failed'
                  : 'processing',
            }
          : null,
      canDelete: mayDelete(rights, ctx, row),
      visibility: row.visibility as Visibility,
      canChangeVisibility: mayChangeVisibility(ctx, row),
      favorite: row.favorite,
      description: row.description,
      tags: row.tags,
      canDescribe: mayDescribe(ctx, describing, row),
      edits: toEdits(row),
    };
  }

  async neighbors(
    ctx: FamilyContext,
    id: string,
    query: FilterQuery = {},
  ): Promise<AssetNeighbors> {
    const asked = parseFilter(query);
    if (!isUuid(id)) throw notFound();
    return this.familyDb.run(ctx, async (trx) => {
      const listed = (by: TimelineFilter) =>
        matchingAssets(trx, ctx, by).where('asset.familyId', '=', ctx.familyId);
      // The photo itself need not match: it may have been shown to the family a moment ago.
      const anchor = await listed(NO_FILTER)
        .where('asset.id', '=', id)
        .select(sql<string>`to_char(asset.sort_at, ${LOCAL_TEXT})`.as('sortAt'))
        .executeTakeFirst();
      if (!anchor) throw notFound();
      const filter = await resolveFilter(trx, ctx, asked);
      // The timeline's keyset order, (sort_at, id) descending, walked one row either way.
      const key = sql`(${anchor.sortAt}::timestamp, ${id}::uuid)`;
      const previous = await listed(filter)
        .where(sql<boolean>`(asset.sort_at, asset.id) > ${key}`)
        .orderBy('asset.sortAt', 'asc')
        .orderBy('asset.id', 'asc')
        .select('asset.id')
        .limit(1)
        .executeTakeFirst();
      const next = await listed(filter)
        .where(sql<boolean>`(asset.sort_at, asset.id) < ${key}`)
        .orderBy('asset.sortAt', 'desc')
        .orderBy('asset.id', 'desc')
        .select('asset.id')
        .limit(1)
        .executeTakeFirst();
      return { previous: previous?.id ?? null, next: next?.id ?? null };
    });
  }
}
